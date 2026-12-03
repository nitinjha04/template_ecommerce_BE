import mongoose, { Document, Schema } from 'mongoose';

export interface IStore extends Document {
  name: string;
  slug: string;
  /** Primary hostname without protocol (e.g. dulhaniya.vercel.app) */
  domain: string;
  /**
   * Extra hostnames that resolve to this store (same products/categories).
   * Use when a new domain should share catalog without duplicating data.
   */
  domainAliases: string[];
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const storeSchema = new Schema<IStore>(
  {
    name: {
      type: String,
      required: [true, 'Store name is required'],
      trim: true,
      maxlength: 120,
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    domain: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    domainAliases: {
      type: [String],
      default: [],
      set: (values: string[]) =>
        Array.from(
          new Set(
            (values ?? [])
              .map((v) => String(v ?? '').trim().toLowerCase())
              .filter(Boolean)
          )
        ),
    },
    isActive: { type: Boolean, default: true, index: true },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform(_doc, ret: Record<string, unknown>) {
        ret.id = String(ret._id);
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

storeSchema.index({ domainAliases: 1 });

export const Store = mongoose.model<IStore>('Store', storeSchema);
