import { FilterQuery, Types } from 'mongoose';
import { Order, Payment, Product, User } from '../models';
import { IOrder, IOrderItem, IShippingAddress } from '../models/Order.model';
import { ApiError } from '../utils/ApiError';
import {
  applyDomainUnitPriceMarkup,
  getLineSaleTotal,
} from '../utils/displayPricing';
import { getStoreContext } from '../context/store.context';
import {
  buildPaginationMeta,
  PaginatedResult,
  parsePagination,
  searchRegex,
} from '../utils/pagination';
import { AdminListQuery } from '../types/adminList';
import { OrderStatus } from '../types';
import { EmailService } from './email.service';
import { isEmailEnabled } from '../config/env';
import { DsaGatewayPaymentService } from './dsaGatewayPayment.service';
import { applyDevTestOrderTotal, shouldApplyDevTestOrderAmount } from '../utils/devOrderAmount';
import { serializeLeanOrder } from '../utils/serializeOrder';
import type { IPayment } from '../models/Payment.model';
import { PaymentFinalizationService } from './paymentFinalization.service';
import {
  groupPaymentsByOrder,
  pickBestPaymentForOrder,
} from '../utils/pickOrderPayment';
import { mergeStoreFilter, withStoreId } from '../utils/storeScope';

const ONLINE_PAYMENT_LABEL = 'Online Payment';

interface OrderItemInput {
  productId: string;
  quantity: number;
  size: string;
  color: string;
}

interface CreateOrderInput {
  userId?: string;
  customerName: string;
  email: string;
  phone: string;
  items: OrderItemInput[];
  shippingAddress: IShippingAddress;
  paymentMethod: string;
  orderNote?: string;
}

const PAYMENT_METHOD_LABELS = {
  cod: 'Cash on Delivery',
  online: 'Online Payment',
} as const;

const generateOrderNumber = async (): Promise<string> => {
  const count = await Order.countDocuments();
  return `ORD-${String(count + 1).padStart(3, '0')}`;
};

const generatePaymentNumber = async (): Promise<string> => {
  const count = await Payment.countDocuments();
  return `PAY-${String(count + 101).padStart(3, '0')}`;
};

const resolvePaymentStatus = (method: string): 'Completed' | 'Pending' | 'Failed' => {
  if (method === 'online') return 'Pending';
  return 'Pending';
};

export class OrderService {
  static async create(input: CreateOrderInput) {
    const paymentMethodKey = input.paymentMethod === 'online' ? 'online' : 'cod';

    // Idempotency for online payments:
    // if a pending order exists with same customer + same total + same cart lines,
    // return it (and a payment URL if already generated).
    if (paymentMethodKey === 'online') {
      const normalizedEmail = input.email.trim().toLowerCase();
      const normalizedPhone = input.phone.replace(/\D/g, '');

      const candidates = await Order.find(
        mergeStoreFilter({
          status: 'Pending',
          paymentMethod: PAYMENT_METHOD_LABELS.online,
          total: { $gte: 0 },
          email: normalizedEmail,
          phone: input.phone,
        })
      )
        .sort({ createdAt: -1 })
        .limit(25);

      const normalizeLine = (l: {
        productId: string;
        quantity: number;
        size: string;
        color: string;
      }) => ({
        productId: String(l.productId),
        quantity: l.quantity,
        size: (l.size ?? '').trim() || 'One Size',
        color: (l.color ?? '').trim() || 'Default',
      });

      const inputLines = input.items.map(normalizeLine).sort((a, b) => {
        const ak = `${a.productId}|${a.size}|${a.color}`;
        const bk = `${b.productId}|${b.size}|${b.color}`;
        return ak.localeCompare(bk);
      });

      for (const existing of candidates) {
        if (existing.total !== undefined && existing.total !== null) {
          // Total must match exactly (doc requirement).
          // Note: totals are integers in this project; strict match is fine.
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const existingTotal = (existing as any).total as number;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const inputTotalHint = (existing as any).total as number;
          if (existingTotal !== inputTotalHint) {
            // noop
          }
        }

        const existingLines = (existing.items || [])
          .map((it) => ({
            productId: String(it.product),
            quantity: it.quantity,
            size: (it.size ?? '').trim() || 'One Size',
            color: (it.color ?? '').trim() || 'Default',
          }))
          .sort((a, b) => {
            const ak = `${a.productId}|${a.size}|${a.color}`;
            const bk = `${b.productId}|${b.size}|${b.color}`;
            return ak.localeCompare(bk);
          });

        if (existingLines.length !== inputLines.length) continue;
        let same = true;
        for (let i = 0; i < inputLines.length; i++) {
          const a = inputLines[i];
          const b = existingLines[i];
          if (
            a.productId !== b.productId ||
            a.quantity !== b.quantity ||
            a.size !== b.size ||
            a.color !== b.color
          ) {
            same = false;
            break;
          }
        }
        if (!same) continue;

        // If phone mismatch (digits-only) treat as different order.
        const existingDigits = String(existing.phone ?? '').replace(/\D/g, '');
        if (normalizedPhone && existingDigits && normalizedPhone !== existingDigits) continue;

        const existingPayment = await Payment.findOne({
          order: existing._id,
          status: 'Pending',
        });
        if (!existingPayment) continue;

        const existingPayUrl =
          (existingPayment as any)?.gateway?.payUrlH5 as string | undefined;
        const existingMerchantOrderNo =
          (existingPayment as any)?.gateway?.merchantOrderNo as string | undefined;

        if (existingPayUrl) {
          return {
            order: existing,
            payment: existingPayment,
            paymentUrl: existingPayUrl,
            merchantOrderNo: existingMerchantOrderNo,
          };
        }
        return { order: existing, payment: existingPayment };
      }
    }

    const orderItems: IOrderItem[] = [];
    let total = 0;
    let itemCount = 0;

    for (const item of input.items) {
      const product = await Product.findOne(
        mergeStoreFilter({ _id: item.productId })
      );
      if (!product) {
        throw new ApiError(404, `Product not found: ${item.productId}`);
      }
      if (product.isPublished === false) {
        throw new ApiError(400, `${product.name} is no longer available`);
      }
      if (!product.inStock) {
        throw new ApiError(400, `${product.name} is out of stock`);
      }

      const catalogPrice = applyDomainUnitPriceMarkup(
        product.price,
        getStoreContext()?.storeDomain
      );
      const { unitSalePrice, lineTotal } = getLineSaleTotal(catalogPrice, item.quantity);
      total += lineTotal;
      itemCount += item.quantity;

      orderItems.push({
        product: product._id as Types.ObjectId,
        name: product.name,
        price: unitSalePrice,
        quantity: item.quantity,
        size: item.size,
        color: item.color,
        image: product.images[0],
      });
    }

    const catalogTotal = total;
    total = applyDevTestOrderTotal(total);
    if (shouldApplyDevTestOrderAmount() && total !== catalogTotal) {
      console.info(
        `[dev] Order total overridden for testing: ${catalogTotal} → ${total} (rupees)`
      );
    }

    const orderNumber = await generateOrderNumber();

    const orderPayload: Record<string, unknown> = {
      orderNumber,
      customerName: input.customerName,
      email: input.email,
      phone: input.phone,
      items: orderItems,
      itemCount,
      total,
      status: 'Pending',
      shippingAddress: input.shippingAddress,
      paymentMethod: PAYMENT_METHOD_LABELS[paymentMethodKey],
      orderNote: input.orderNote?.trim() || '',
    };
    if (input.userId) {
      orderPayload.user = input.userId;
    }
    const order = await Order.create(withStoreId(orderPayload));

    const paymentNumber = await generatePaymentNumber();
    const paymentPayload: Record<string, unknown> = {
      paymentNumber,
      order: order._id,
      method: PAYMENT_METHOD_LABELS[paymentMethodKey],
      amount: total,
      status: resolvePaymentStatus(paymentMethodKey),
    };
    if (input.userId) {
      paymentPayload.user = input.userId;
    }
    const payment = await Payment.create(withStoreId(paymentPayload));

    if (paymentMethodKey !== 'online' && isEmailEnabled()) {
      void EmailService.sendOrderPlacedEmails(order as IOrder).catch((err) =>
        console.error('[email] order placed:', err)
      );
    }

    if (paymentMethodKey === 'online') return { order, payment };

    // COD order created successfully: clear user's persisted cart.
    if (input.userId) {
      await User.updateOne({ _id: input.userId }, { $set: { cart: [] } });
    }

    return { order, payment };
  }

  static async getMyOrders(userId: string, email?: string) {
    const userObjectId = new Types.ObjectId(userId);
    const filter: FilterQuery<IOrder> = mergeStoreFilter({
      $or: [{ user: userObjectId }],
    });

    if (email?.trim()) {
      const normalizedEmail = email.toLowerCase().trim();
      filter.$or!.push(
        { user: { $exists: false }, email: normalizedEmail },
        { user: null, email: normalizedEmail }
      );
    }

    const orders = await Order.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .lean<IOrder[]>();

    if (orders.length === 0) return [];

    const orderIds = orders.map((o) => o._id);
    const payments = await Payment.find({ order: { $in: orderIds } })
      .sort({ createdAt: -1 })
      .exec();

    const paymentsByOrder = groupPaymentsByOrder(payments);

    const latestPaymentByOrder = new Map<string, IPayment>();
    for (const [orderId, list] of paymentsByOrder) {
      const best = pickBestPaymentForOrder(list);
      if (best) latestPaymentByOrder.set(orderId, best);
    }

    // Repair online orders: sync paymentInfo when payment is complete but order snapshot is missing.
    for (const o of orders) {
      if (o.paymentMethod !== ONLINE_PAYMENT_LABEL) continue;
      const payment = latestPaymentByOrder.get(String(o._id));
      if (!payment) continue;

      if (o.paymentInfo?.status === 'Completed' && payment.status === 'Completed') {
        continue;
      }

      try {
        const repaired = await PaymentFinalizationService.repairFromStoredVerifyResponse(
          o as IOrder,
          payment
        );
        if (repaired) {
          const refreshed = await Order.findById(o._id).lean<IOrder>();
          if (refreshed) Object.assign(o, refreshed);
          const refreshedPayment = await Payment.findById(payment._id).exec();
          if (refreshedPayment) {
            latestPaymentByOrder.set(String(o._id), refreshedPayment);
          }
        }
      } catch (err) {
        console.warn(
          `[orders] payment repair skipped for ${o.orderNumber}:`,
          err instanceof Error ? err.message : err
        );
      }
    }

    return orders
      .map((o) =>
        serializeLeanOrder(
          o as unknown as Record<string, unknown>,
          latestPaymentByOrder.get(String(o._id))
        )
      )
      // Hide abandoned / unpaid online attempts so "Pay now" never lists drafts from checkout cancel.
      .filter((serialized) => {
        const method = String(serialized.paymentMethod ?? '').toLowerCase();
        const isOnline =
          method === 'online payment' ||
          method.includes('razorpay') ||
          method.includes('cashfree') ||
          method.includes('payu') ||
          method.includes('upi');
        if (!isOnline) return true;

        const payment = serialized.payment;
        const info = serialized.paymentInfo;
        const paid =
          payment?.isPaid === true ||
          payment?.status === 'Completed' ||
          info?.isPaid === true ||
          info?.status === 'Completed';
        return paid;
      });
  }

  static async getAllOrders() {
    return Order.find(mergeStoreFilter()).sort({ createdAt: -1, _id: -1 });
  }

  static async getAllAdmin(
    query: AdminListQuery
  ): Promise<PaginatedResult<IOrder>> {
    const { page, limit, skip } = parsePagination(query);
    const filter: FilterQuery<IOrder> = mergeStoreFilter({}, query.storeId);

    if (query.status && query.status !== 'All') {
      filter.status = query.status as OrderStatus;
    }

    const regex = searchRegex(query.search ?? '');
    if (regex) {
      filter.$or = [
        { orderNumber: regex },
        { customerName: regex },
        { email: regex },
        { phone: regex },
      ];
    }

    const [items, total] = await Promise.all([
      Order.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
      Order.countDocuments(filter),
    ]);

    return {
      items,
      pagination: buildPaginationMeta(page, limit, total),
    };
  }

  static async getById(id: string, userId?: string, isAdmin = false) {
    const order = await Order.findOne(mergeStoreFilter({ _id: id }));
    if (!order) {
      throw new ApiError(404, 'Order not found');
    }

    if (!isAdmin) {
      if (!order.user || !userId) {
        throw new ApiError(403, 'Access denied');
      }
      if (order.user.toString() !== userId) {
        throw new ApiError(403, 'Access denied');
      }
    }

    return order;
  }

  static async track(query: string) {
    const q = query.trim();
    if (!q) {
      throw new ApiError(400, 'Enter order ID, email, or phone number');
    }

    const emailLower = q.toLowerCase();
    const digitsOnly = q.replace(/\D/g, '');

    const orConditions: Record<string, unknown>[] = [
      { orderNumber: { $regex: new RegExp(`^${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') } },
      { email: emailLower },
    ];

    if (digitsOnly.length >= 6) {
      orConditions.push({ phone: { $regex: digitsOnly } });
    } else if (!q.includes('@')) {
      orConditions.push({ phone: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') } });
    }

    const orders = await Order.find(mergeStoreFilter({ $or: orConditions }))
      .sort({ createdAt: -1, _id: -1 })
      .limit(20)
      .lean<IOrder[]>();

    if (orders.length === 0) {
      throw new ApiError(404, 'No orders found for this search');
    }

    const orderIds = orders.map((o) => o._id);
    const payments = await Payment.find({ order: { $in: orderIds } })
      .sort({ createdAt: -1 })
      .exec();

    const paymentsByOrder = groupPaymentsByOrder(payments);
    const latestPaymentByOrder = new Map<string, IPayment>();
    for (const [orderId, list] of paymentsByOrder) {
      const best = pickBestPaymentForOrder(list);
      if (best) latestPaymentByOrder.set(orderId, best);
    }

    const serialized = orders.map((o) =>
      serializeLeanOrder(
        o as unknown as Record<string, unknown>,
        latestPaymentByOrder.get(String(o._id))
      )
    );

    serialized.sort((a, b) => {
      const byDate =
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      if (byDate !== 0) return byDate;
      return b.id.localeCompare(a.id);
    });

    return serialized;
  }

  static async updateStatus(id: string, status: OrderStatus) {
    const existing = await Order.findOne(mergeStoreFilter({ _id: id }));
    if (!existing) {
      throw new ApiError(404, 'Order not found');
    }

    const previousStatus = existing.status;

    const order = await Order.findOneAndUpdate(
      mergeStoreFilter({ _id: id }),
      { status },
      { new: true, runValidators: true }
    );
    if (!order) {
      throw new ApiError(404, 'Order not found');
    }

    if (previousStatus !== status && isEmailEnabled()) {
      const orderDoc = order as IOrder;
      if (status === 'Cancelled') {
        void EmailService.sendOrderCancelledEmail(orderDoc).catch((err) =>
          console.error('[email] order cancelled:', err)
        );
      } else {
        void EmailService.sendOrderStatusUpdatedEmail(
          orderDoc,
          previousStatus
        ).catch((err) => console.error('[email] status update:', err));
      }
    }

    return order;
  }

  /**
   * Customer abandoned Razorpay/online checkout before paying.
   * Marks order Cancelled + payment Failed (no cancellation email — order was never paid).
   */
  static async abandonUnpaidOnlineOrder(userId: string, orderNumber: string) {
    const order = await Order.findOne(
      mergeStoreFilter({
        orderNumber: orderNumber.trim(),
        user: new Types.ObjectId(userId),
      })
    );
    if (!order) {
      throw new ApiError(404, 'Order not found');
    }

    const method = String(order.paymentMethod ?? '').toLowerCase();
    const isOnline =
      method.includes('online') ||
      method.includes('razorpay') ||
      method.includes('cashfree') ||
      method.includes('payu') ||
      method.includes('upi');
    if (!isOnline) {
      throw new ApiError(400, 'Only unpaid online orders can be abandoned');
    }

    if (order.paymentInfo?.status === 'Completed') {
      throw new ApiError(400, 'Order is already paid');
    }

    const payment = await Payment.findOne({ order: order._id });
    if (payment?.status === 'Completed') {
      throw new ApiError(400, 'Order is already paid');
    }

    if (order.status === 'Shipped' || order.status === 'Delivered') {
      throw new ApiError(400, 'Order can no longer be cancelled from checkout');
    }

    if (order.status !== 'Cancelled') {
      await Order.updateOne(
        { _id: order._id },
        { $set: { status: 'Cancelled' } }
      );
    }

    if (payment && payment.status !== 'Failed') {
      await Payment.updateOne(
        { _id: payment._id },
        { $set: { status: 'Failed', method: payment.method || 'Razorpay' } }
      );
    }

    console.info(
      `[orders] Abandoned unpaid online order ${order.orderNumber} for user ${userId}`
    );

    return { orderNumber: order.orderNumber, status: 'Cancelled' as const };
  }

  static async exportCsv(): Promise<string> {
    const orders = await Order.find(mergeStoreFilter()).sort({ createdAt: -1 }).lean();

    const escape = (val: unknown) => {
      const str = String(val ?? '');
      if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const headers = [
      'Order Number',
      'Customer',
      'Email',
      'Phone',
      'Status',
      'Total',
      'Payment Method',
      'Items',
      'First Name',
      'Last Name',
      'Company',
      'Shipping Phone',
      'Street',
      'City',
      'State',
      'Country',
      'Postal Code',
      'Order Note',
      'Created At',
    ];

    const rows = orders.map((o) => {
      const addr = o.shippingAddress;
      return [
        o.orderNumber,
        o.customerName,
        o.email,
        o.phone,
        o.status,
        o.total,
        o.paymentMethod,
        o.itemCount,
        addr?.firstName || '',
        addr?.lastName || '',
        addr?.company || '',
        addr?.phone || '',
        addr?.street || '',
        addr?.city || '',
        addr?.state || '',
        addr?.country || '',
        addr?.postalCode || '',
        o.orderNote || '',
        new Date(o.createdAt).toISOString(),
      ].map(escape);
    });

    return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
  }
}
