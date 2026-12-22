/**
 * PLT (and similar) scrapes sometimes store a full breadcrumb as the category:
 *   "Brands > Clauneck > Clauneck Clothing > Clauneck Denim"
 * Shop filters and header chips should show only the leaf: "Denim".
 */

const BRAND_PREFIX =
  /^(pretty\s*little\s*thing|plt(\s+shape)?|clauneck|nextriva|higreenny|bhojak|mohdeep|bros)\s+/i;

const JUNK_LEAF =
  /^(brands?|clothing|clothes|women'?s?|men'?s?|shop by fit|shop)$/i;

export const isPathStyleCategory = (value?: string | null): boolean =>
  String(value ?? '').includes('>');

const WOMEN_CATEGORY_PREFIX = /^women(['’]s)?\s+/i;
const MEN_CATEGORY_PREFIX = /^men(['’]s)?\s+/i;

export const isMenPrefixedCategory = (value?: string | null): boolean =>
  MEN_CATEGORY_PREFIX.test(String(value ?? '').trim());

export const isWomenPrefixedCategory = (value?: string | null): boolean =>
  WOMEN_CATEGORY_PREFIX.test(String(value ?? '').trim());

/** Live men/women shops classify unprefixed names such as "hats" as shared. */
export const withWomenCategoryPrefix = (value?: string | null): string => {
  const text = String(value ?? '').trim();
  if (!text || isWomenPrefixedCategory(text) || isMenPrefixedCategory(text)) {
    return text;
  }
  return `women ${text}`;
};

export const stripWomenCategoryPrefix = (value?: string | null): string => {
  const text = String(value ?? '').trim();
  const stripped = text.replace(WOMEN_CATEGORY_PREFIX, '').trim();
  return stripped || text;
};

export const shortenCategoryLabel = (value?: string | null): string => {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (!isPathStyleCategory(text)) return text;

  const parts = text
    .split(/\s*>\s*/)
    .map((part) => part.trim().replace(BRAND_PREFIX, '').trim())
    .filter(Boolean);

  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const leaf = parts[i];
    if (leaf && !JUNK_LEAF.test(leaf)) return leaf;
  }

  return parts[parts.length - 1] || text;
};
