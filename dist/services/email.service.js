"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EmailService = void 0;
const brevo_1 = require("../config/brevo");
const emailTransport_1 = require("../config/emailTransport");
const mail_1 = require("../config/mail");
const env_1 = require("../config/env");
const Store_model_1 = require("../models/Store.model");
const store_context_1 = require("../context/store.context");
const orderEmailTemplates_1 = require("../emails/orderEmailTemplates");
const passwordChangedEmail_1 = require("../emails/passwordChangedEmail");
const passwordResetEmail_1 = require("../emails/passwordResetEmail");
const passwordResetOtpEmail_1 = require("../emails/passwordResetOtpEmail");
const passwordResetSuccessEmail_1 = require("../emails/passwordResetSuccessEmail");
const signupOtpEmail_1 = require("../emails/signupOtpEmail");
const signupWelcomeEmail_1 = require("../emails/signupWelcomeEmail");
const ApiError_1 = require("../utils/ApiError");
/**
 * Transactional email via SMTP (Nodemailer), with optional Brevo fallback.
 */
class EmailService {
    static getBrandName() {
        const store = (0, store_context_1.getStoreContext)();
        return store?.storeName?.trim() || 'Casaq';
    }
    static async resolveOrderStoreDomain(order) {
        const fromContext = (0, store_context_1.getStoreContext)()?.storeDomain;
        if (fromContext)
            return fromContext;
        if (!order.store)
            return undefined;
        const store = await Store_model_1.Store.findById(order.store).select('domain').lean();
        return store?.domain ?? undefined;
    }
    static async sendToOrderAdmins(order, email) {
        const domain = await this.resolveOrderStoreDomain(order);
        const recipients = (0, env_1.getOrderAdminNotificationRecipients)(domain);
        await Promise.all(recipients.map((to) => this.send(to, email.subject, email.html, {
            mustDeliver: (0, env_1.isEmailEnabled)(),
        })));
    }
    static async send(to, subject, html, options = {}) {
        const { mustDeliver = false } = options;
        const canSend = (0, env_1.isEmailEnabled)() && (0, env_1.isEmailConfigured)();
        if (!canSend) {
            console.warn('[email] Send skipped — mail not ready:', {
                to,
                subject,
                mustDeliver,
                isEmailEnabled: (0, env_1.isEmailEnabled)(),
                isEmailConfigured: (0, env_1.isEmailConfigured)(),
                EMAIL_ENABLED_RAW: process.env.EMAIL_ENABLED ?? '(unset)',
            });
            (0, env_1.logEmailEnvDiagnostics)(`send-skipped:${subject}`);
            if (mustDeliver) {
                throw new ApiError_1.ApiError(503, 'Email service is not configured. Please contact support or try again later.');
            }
            return;
        }
        const transport = (0, emailTransport_1.getEmailTransport)();
        const storeDomain = (0, store_context_1.getStoreContext)()?.storeDomain;
        const from = (0, env_1.getEmailFromForDomain)(storeDomain);
        console.log('[email] Attempting send:', { to, subject, transport, from, storeDomain });
        try {
            if (transport === 'smtp') {
                const result = await (0, mail_1.getMailTransporter)().sendMail({
                    from,
                    to,
                    subject,
                    html,
                });
                console.log(`[email] Sent via SMTP: "${subject}" → ${to} (id: ${result.messageId})`);
                return;
            }
            if (transport === 'brevo') {
                const result = await (0, brevo_1.sendViaBrevo)({ to, subject, html, from });
                console.log(`[email] Sent via Brevo: "${subject}" → ${to} (id: ${result.messageId})`);
                return;
            }
            throw new Error('No email transport configured');
        }
        catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            console.error(`[email] Failed to send "${subject}" → ${to}:`, detail);
            if (err instanceof ApiError_1.ApiError)
                throw err;
            throw new ApiError_1.ApiError(502, 'Failed to send email. Please check your email address and try again.');
        }
    }
    /** Buyer + admin notification after online payment is confirmed. */
    static async sendOrderPaymentConfirmedEmails(order, payment) {
        const buyer = (0, orderEmailTemplates_1.orderPaymentConfirmedBuyerEmail)(order, payment);
        await this.send(order.email, buyer.subject, buyer.html, {
            mustDeliver: (0, env_1.isEmailEnabled)(),
        });
        const admin = (0, orderEmailTemplates_1.orderPaymentConfirmedAdminEmail)(order, payment);
        await this.sendToOrderAdmins(order, admin);
    }
    /** Buyer + admin notification when an order is placed (e.g. COD). */
    static async sendOrderPlacedEmails(order) {
        const buyer = (0, orderEmailTemplates_1.orderPlacedBuyerEmail)(order);
        await this.send(order.email, buyer.subject, buyer.html, {
            mustDeliver: (0, env_1.isEmailEnabled)(),
        });
        const admin = (0, orderEmailTemplates_1.orderPlacedAdminEmail)(order);
        await this.sendToOrderAdmins(order, admin);
    }
    /** Buyer notification when order status changes. */
    static async sendOrderStatusUpdatedEmail(order, previousStatus) {
        const { subject, html } = (0, orderEmailTemplates_1.orderStatusUpdatedEmail)(order, previousStatus);
        await this.send(order.email, subject, html, {
            mustDeliver: (0, env_1.isEmailEnabled)(),
        });
    }
    /** Buyer notification when an order is cancelled. */
    static async sendOrderCancelledEmail(order) {
        const { subject, html } = (0, orderEmailTemplates_1.orderCancelledEmail)(order);
        await this.send(order.email, subject, html, {
            mustDeliver: (0, env_1.isEmailEnabled)(),
        });
    }
    static async sendWelcomeEmail(to, name) {
        const brandName = this.getBrandName();
        const { subject, html } = (0, signupWelcomeEmail_1.signupWelcomeEmail)(name, env_1.env.frontendUrl, brandName);
        await this.send(to, subject, html, { mustDeliver: (0, env_1.isEmailEnabled)() });
    }
    static async sendPasswordChangedEmail(to, name) {
        const brandName = this.getBrandName();
        const { subject, html } = (0, passwordChangedEmail_1.passwordChangedEmail)(name, brandName);
        await this.send(to, subject, html, { mustDeliver: (0, env_1.isEmailEnabled)() });
    }
    static async sendPasswordResetEmail(to, name, resetUrl) {
        const brandName = this.getBrandName();
        const { subject, html } = (0, passwordResetEmail_1.passwordResetEmail)(resetUrl, name, brandName);
        await this.send(to, subject, html, { mustDeliver: (0, env_1.isEmailEnabled)() });
    }
    static async sendPasswordResetSuccessEmail(to, name) {
        const brandName = this.getBrandName();
        const { subject, html } = (0, passwordResetSuccessEmail_1.passwordResetSuccessEmail)(name, brandName);
        await this.send(to, subject, html, { mustDeliver: (0, env_1.isEmailEnabled)() });
    }
    static async sendPasswordResetOtp(to, name, otp) {
        console.log('[email] sendPasswordResetOtp called:', {
            to,
            mustDeliver: (0, env_1.isEmailEnabled)(),
        });
        const brandName = this.getBrandName();
        const { subject, html } = (0, passwordResetOtpEmail_1.passwordResetOtpEmail)(otp, name, brandName);
        await this.send(to, subject, html, { mustDeliver: (0, env_1.isEmailEnabled)() });
    }
    static async sendSignupOtp(to, name, otp) {
        const brandName = this.getBrandName();
        const { subject, html } = (0, signupOtpEmail_1.signupOtpEmail)(otp, name, brandName);
        await this.send(to, subject, html, { mustDeliver: (0, env_1.isEmailEnabled)() });
    }
}
exports.EmailService = EmailService;
