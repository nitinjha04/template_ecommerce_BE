import { FilterQuery } from 'mongoose';
import { Category, ICategory, IProduct, Product } from '../models';
import { ApiError } from '../utils/ApiError';
import {
  isMenPrefixedCategory,
  shortenCategoryLabel,
  withWomenCategoryPrefix,
} from '../utils/category-label';
import { slugify } from '../utils/slug';
import { mergeStoreFilter, withStoreId } from '../utils/storeScope';
import { getStoreContext } from '../context/store.context';
import { normalizeStoreDomain } from '../utils/storeDomain';

const ensureUniqueSlug = async (
  base: string,
  excludeId?: string
): Promise<string> => {
  const root = slugify(base) || 'category';
  let attempt = 0;
  while (attempt < 100) {
    const candidate = attempt === 0 ? root : `${root}-${attempt}`;
    const filter = mergeStoreFilter({ slug: candidate });
    if (excludeId) filter._id = { $ne: excludeId };
    const exists = await Category.findOne(filter).select('_id').lean();
    if (!exists) return candidate;
    attempt += 1;
  }
  return `${root}-${Date.now()}`;
};

const withShortNames = (rows: ICategory[]): ICategory[] => {
  const seen = new Set<string>();
  const out: ICategory[] = [];
  for (const row of rows) {
    const name = shortenCategoryLabel(row.name);
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push({ ...row, name } as unknown as ICategory);
  }
  return out;
};

/** Categories with fewer published products than this stay out of the storefront. */
export const MIN_LISTED_PRODUCTS = 20;

const MEN_CATEGORY_RX = "^men(['’]s)?(\\s|$)";

const categoryCountKey = (value?: string | null): string =>
  shortenCategoryLabel(value).toLowerCase();

/** Same gender rules as product listing, so Men never sees empty women's chips. */
const departmentProductFilter = (
  department?: 'men' | 'women'
): FilterQuery<IProduct> | null => {
  const menClauses: FilterQuery<IProduct>[] = [
    { tags: { $in: ['men', 'mens', 'menswear'] } },
    { category: { $regex: MEN_CATEGORY_RX, $options: 'i' } },
    { breadcrumbCategory: { $regex: MEN_CATEGORY_RX, $options: 'i' } },
  ];
  if (department === 'men') return { $or: menClauses };
  if (department === 'women') return { $nor: menClauses };
  return null;
};

const countProductsByCategory = async (
  department?: 'men' | 'women'
): Promise<Map<string, number>> => {
  const gender = departmentProductFilter(department);
  const match: FilterQuery<IProduct> = mergeStoreFilter({
    isPublished: { $ne: false },
  });
  if (gender) {
    const existingAnd = Array.isArray(match.$and) ? match.$and : [];
    match.$and = [...existingAnd, gender];
  }

  const counts = await Product.aggregate<{ _id: string; count: number }>([
    { $match: match },
    {
      $group: {
        _id: { $ifNull: ['$category', ''] },
        count: { $sum: 1 },
      },
    },
  ]);

  const byName = new Map<string, number>();
  for (const row of counts) {
    const key = categoryCountKey(String(row._id ?? ''));
    if (!key) continue;
    byName.set(key, (byName.get(key) ?? 0) + Number(row.count ?? 0));
  }
  return byName;
};

export class CategoryService {
  static async listActive(
    department?: 'men' | 'women'
  ): Promise<ICategory[]> {
    const rows = await Category.find(mergeStoreFilter({ isActive: { $ne: false } }))
      .select('name slug sortOrder isActive')
      .sort({ sortOrder: 1, name: 1 })
      .lean<ICategory[]>();

    const globalCounts = await countProductsByCategory();
    const departmentCounts = department
      ? await countProductsByCategory(department)
      : globalCounts;

    const kept = rows.filter((row) => {
      const key = categoryCountKey(row.name);
      const listed = (globalCounts.get(key) ?? 0) >= MIN_LISTED_PRODUCTS;
      if (!listed) return false;
      if (!department) return true;
      // Hide chips that would open an empty shop for this department.
      return (departmentCounts.get(key) ?? 0) > 0;
    });
    const named = withShortNames(kept);
    if (department) return named;

    // Live Clauneck fetches /categories once, then keeps unprefixed names
    // such as "hats" under Men. Label women-only categories so that cached
    // client filter hides empty Men chips without a storefront rebuild.
    const storeDomain = normalizeStoreDomain(
      getStoreContext()?.storeDomain ?? ''
    );
    if (storeDomain !== 'clauneckshop.in') return named;

    const menPrefixedCount = named.filter((row) =>
      isMenPrefixedCategory(row.name)
    ).length;
    if (menPrefixedCount < 3) return named;

    const menCounts = await countProductsByCategory('men');
    const womenCounts = await countProductsByCategory('women');
    return named.map((row) => {
      const key = categoryCountKey(row.name);
      const menCount = menCounts.get(key) ?? 0;
      const womenCount = womenCounts.get(key) ?? 0;
      if (menCount > 0 || womenCount === 0) return row;
      row.name = withWomenCategoryPrefix(row.name);
      return row;
    });
  }

  static async listAll(): Promise<ICategory[]> {
    const rows = await Category.find(mergeStoreFilter())
      .select('name slug sortOrder isActive')
      .sort({ sortOrder: 1, name: 1 })
      .lean<ICategory[]>();
    return withShortNames(rows);
  }

  static async create(data: {
    name: string;
    sortOrder?: number;
    isActive?: boolean;
  }): Promise<ICategory> {
    const name = shortenCategoryLabel(data.name);
    if (!name) {
      throw new ApiError(400, 'Category name is required');
    }

    const existing = await Category.findOne(
      mergeStoreFilter({
        name: {
          $regex: new RegExp(
            `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
            'i'
          ),
        },
      })
    );
    if (existing) {
      throw new ApiError(409, 'Category already exists');
    }

    const slug = await ensureUniqueSlug(name);
    return Category.create(
      withStoreId({
        name,
        slug,
        sortOrder: data.sortOrder ?? 0,
        isActive: data.isActive ?? true,
      })
    );
  }

  static async update(
    id: string,
    data: Partial<{ name: string; sortOrder: number; isActive: boolean }>
  ): Promise<ICategory> {
    const category = await Category.findOne(mergeStoreFilter({ _id: id }));
    if (!category) {
      throw new ApiError(404, 'Category not found');
    }

    if (data.name !== undefined) {
      const name = shortenCategoryLabel(data.name);
      if (!name) {
        throw new ApiError(400, 'Category name is required');
      }
      const duplicate = await Category.findOne(
        mergeStoreFilter({
          _id: { $ne: id },
          name: {
            $regex: new RegExp(
              `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
              'i'
            ),
          },
        })
      );
      if (duplicate) {
        throw new ApiError(409, 'Category name already in use');
      }

      const oldName = category.name;
      category.name = name;
      category.slug = await ensureUniqueSlug(name, id);

      if (oldName !== name) {
        await Product.updateMany(
          mergeStoreFilter({ category: oldName }),
          { $set: { category: name } }
        );
      }
    }

    if (data.sortOrder !== undefined) category.sortOrder = data.sortOrder;
    if (data.isActive !== undefined) category.isActive = data.isActive;

    await category.save();
    return category;
  }

  static async remove(id: string): Promise<void> {
    const category = await Category.findOne(mergeStoreFilter({ _id: id }));
    if (!category) {
      throw new ApiError(404, 'Category not found');
    }

    const productCount = await Product.countDocuments(
      mergeStoreFilter({ category: category.name })
    );
    if (productCount > 0) {
      throw new ApiError(
        400,
        `Cannot delete category with ${productCount} product(s). Reassign products first.`
      );
    }

    await Category.findOneAndDelete(mergeStoreFilter({ _id: id }));
  }

  /** Ensures category exists when saving a product (by display name). */
  static async resolveProductCategory(name: string): Promise<string> {
    const trimmed = shortenCategoryLabel(name);
    if (!trimmed) {
      throw new ApiError(400, 'Category is required');
    }

    const existing = await Category.findOne(
      mergeStoreFilter({
        name: {
          $regex: new RegExp(
            `^${trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
            'i'
          ),
        },
      })
    ).lean();

    if (!existing) {
      const created = await CategoryService.create({ name: trimmed });
      return created.name;
    }

    if (!existing.isActive) {
      throw new ApiError(400, 'Category is disabled');
    }

    return existing.name;
  }
}
