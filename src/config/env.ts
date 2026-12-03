import dotenv from "dotenv";
import { normalizeStoreDomain } from "../utils/storeDomain";

dotenv.config();

const required = ["MONGODB_URI", "JWT_SECRET"] as const;

for (const key of required) {
  if (!process.env[key]) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
}

const isLocalOrIpHostname = (host: string): boolean =>
  host === "localhost" ||
  host.endsWith(".localhost") ||
  /^\d{1,3}(\.\d{1,3}){3}$/.test(host);

/**
 * Normalize an origin and add the www ↔ apex twin.
 * One env entry (e.g. https://casaq.in) is enough for both casaq.in and www.casaq.in CORS.
 * Skips localhost / bare IPs where www does not apply.
 */
const expandOriginVariants = (raw: string): string[] => {
  const trimmed = raw.trim().replace(/\/$/, "");
  if (!trimmed) return [];

  let origin = trimmed;
  if (!/^https?:\/\//i.test(origin)) {
    origin = `https://${origin}`;
  }

  try {
    const url = new URL(origin);
    const protocol = url.protocol.toLowerCase();
    if (protocol !== "http:" && protocol !== "https:") return [trimmed];

    const host = url.hostname.toLowerCase();
    if (!host || isLocalOrIpHostname(host)) {
      const port = url.port ? `:${url.port}` : "";
      return [`${protocol}//${host}${port}`];
    }

    const apex = host.startsWith("www.") ? host.slice(4) : host;
    const www = `www.${apex}`;
    const port = url.port ? `:${url.port}` : "";
    return [`${protocol}//${apex}${port}`, `${protocol}//${www}${port}`];
  } catch {
    return [trimmed];
  }
};

const addOriginVariants = (bucket: Set<string>, raw?: string): void => {
  if (!raw?.trim()) return;
  for (const part of raw.split(",")) {
    for (const variant of expandOriginVariants(part)) {
      bucket.add(variant);
    }
  }
};

/** Public storefront URL used for PayPro return / success redirects. */
const parseStoreFrontendUrls = (): ReadonlyMap<string, string> => {
  const raw = (process.env.STORE_FRONTEND_URLS ?? "").trim();
  const map = new Map<string, string>();
  if (!raw) return map;

  for (const entry of raw.split(";")) {
    const eqIdx = entry.indexOf("=");
    if (eqIdx <= 0) continue;
    const domain = normalizeStoreDomain(entry.slice(0, eqIdx));
    let origin = entry.slice(eqIdx + 1).trim().replace(/\/$/, "");
    if (!domain || !origin) continue;
    if (!/^https?:\/\//i.test(origin)) {
      origin = `https://${origin}`;
    }
    map.set(domain, origin.replace(/\/$/, ""));
  }
  return map;
};

const storeFrontendUrls = parseStoreFrontendUrls();

/**
 * CORS allowlist:
 * - CORS_ORIGIN → extras (localhost, Vercel previews, one-offs)
 * - FRONTEND_URL → legacy multi-value lists still accepted
 * - STORE_FRONTEND_URLS → each storefront (preferred source of truth for live shops)
 *
 * www / non-www variants are added automatically for every https origin.
 * For a new custom-domain shop you usually only need STORE_FRONTEND_URLS once.
 */
const buildCorsOrigins = (): string[] => {
  const origins = new Set<string>();

  addOriginVariants(origins, process.env.CORS_ORIGIN);
  addOriginVariants(origins, process.env.FRONTEND_URL);

  for (const [domain, origin] of storeFrontendUrls) {
    addOriginVariants(origins, origin);
    if (!domain.includes("localhost") && !isLocalOrIpHostname(domain)) {
      addOriginVariants(origins, `https://${domain}`);
    }
  }

  return [...origins];
};

export const env = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port: Number(process.env.PORT) || 5000,
  mongodbUri: process.env.MONGODB_URI!,
  jwtSecret: process.env.JWT_SECRET!,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? "7d",
  /** Deduped allowlist with automatic www ↔ apex pairs. */
  corsOrigin: buildCorsOrigins(),
  dsaGateway: {
    merchantId: process.env.MERCHANT_ID ?? "",
    privateKey: process.env.PRIVATE_KEY ?? "",
    publicKey: process.env.PUBLIC_KEY ?? "",
    baseUrl: (process.env.PAYMENT_BASE_URL ?? "").replace(/\/$/, ""),
    gatewayId: process.env.GATEWAY_ID ? Number(process.env.GATEWAY_ID) : undefined,
    gatewayIds: (process.env.DSA_GATEWAY_IDS ?? "")
      .split(",")
      .map((v) => Number(String(v).trim()))
      .filter((n) => Number.isFinite(n) && n > 0),
  },
  directUpi: {
    vpa: (process.env.DIRECT_UPI_VPA ?? "").trim(),
  },
  razorpay: {
    /** Global / fallback credentials (used when store has no STORE_RAZORPAY_KEYS entry). */
    keyId: (process.env.RAZORPAY_KEY_ID ?? "").trim(),
    keySecret: (process.env.RAZORPAY_KEY_SECRET ?? "").trim(),
    /** Optional — set from Razorpay Dashboard → Webhooks for payment.captured. */
    webhookSecret: (process.env.RAZORPAY_WEBHOOK_SECRET ?? "").trim(),
  },
  cashfree: {
    /** Global / fallback (optional). Prefer STORE_CASHFREE_KEYS per store. */
    appId: (process.env.CASHFREE_APP_ID ?? "").trim(),
    secretKey: (process.env.CASHFREE_SECRET_KEY ?? "").trim(),
    /** sandbox | production */
    env: ((process.env.CASHFREE_ENV ?? "production").trim().toLowerCase() ===
    "sandbox"
      ? "sandbox"
      : "production") as "sandbox" | "production",
  },
  payu: {
    /** Global / fallback (optional). Prefer STORE_PAYU_KEYS per store. */
    key: (process.env.PAYU_KEY ?? "").trim(),
    salt: (process.env.PAYU_SALT ?? "").trim(),
    clientId: (process.env.PAYU_CLIENT_ID ?? "").trim(),
    clientSecret: (process.env.PAYU_CLIENT_SECRET ?? "").trim(),
    /** test | production */
    env: ((process.env.PAYU_ENV ?? "production").trim().toLowerCase() === "test"
      ? "test"
      : "production") as "test" | "production",
  },
  imagekit: {
    publicKey: process.env.IMAGEKIT_PUBLIC_KEY ?? "",
    privateKey: process.env.IMAGEKIT_PRIVATE_KEY ?? "",
    urlEndpoint: process.env.IMAGEKIT_URL_ENDPOINT ?? "",
  },
  seedAdmin: {
    email: process.env.SEED_ADMIN_EMAIL ?? "casaqte@gmail.com",
    password: process.env.SEED_ADMIN_PASSWORD ?? "Admin@123",
    name: process.env.SEED_ADMIN_NAME ?? "Casaq Admin",
  },
  /** SMTP (Nodemailer) + sender / admin notification inbox. */
  smtp: {
    host: (process.env.SMTP_HOST ?? "").trim(),
    port: Number(process.env.SMTP_PORT) || 587,
    secure: process.env.SMTP_SECURE === "true",
    user: (process.env.SMTP_USER ?? "").trim(),
    pass: (process.env.SMTP_PASS ?? "").trim(),
    from:
      process.env.EMAIL_FROM ??
      process.env.SMTP_FROM ??
      "Casaq <casaqte@gmail.com>",
    fromCasaq:
      (process.env.EMAIL_FROM_CASAQ ?? process.env.SMTP_FROM_CASAQ ?? "").trim(),
    fromArgen:
      (process.env.EMAIL_FROM_ARGEN ?? process.env.SMTP_FROM_ARGEN ?? "").trim(),
    adminEmail:
      process.env.ADMIN_EMAIL ??
      process.env.SEED_ADMIN_EMAIL ??
      "casaqte@gmail.com",
  },
  emailEnabled: process.env.EMAIL_ENABLED === "true",
  /** Optional Brevo/Sendinblue fallback (HTTPS API). */
  brevo: {
    apiKey: (
      process.env.SENDINBLUE_API_KEY ??
      process.env.BREVO_API_KEY ??
      ""
    ).trim(),
  },
  /**
   * Global storefront fallback only (emails / unknown-domain redirects).
   * Prefer a single URL — not a list of every shop. Per-store origins live in STORE_FRONTEND_URLS.
   * (Comma-separated values are still accepted for CORS merging; only the first is used here.)
   */
  frontendUrl:
    process.env.FRONTEND_URL?.split(",")[0]?.trim() || "http://localhost:5173",
  /** Hostname used when Origin is localhost or missing (multi-store). */
  defaultStoreDomain:
    (process.env.DEFAULT_STORE_DOMAIN ?? "dulhaniya.vercel.app").trim().toLowerCase(),
};

/**
 * Map extra hostnames → primary store domain.
 * Same catalog/products without duplicating rows.
 * Format: alias=primaryDomain;alias2=primaryDomain
 * Example: anishquishop.in=clauneckstore.in;anishqui.in=clauneckstore.in
 */
const parseStoreDomainAliases = (): ReadonlyMap<string, string> => {
  const raw = (process.env.STORE_DOMAIN_ALIASES ?? "").trim();
  const map = new Map<string, string>();
  if (!raw) return map;

  for (const entry of raw.split(";")) {
    const eqIdx = entry.indexOf("=");
    if (eqIdx <= 0) continue;
    const alias = normalizeStoreDomain(entry.slice(0, eqIdx));
    const target = entry.slice(eqIdx + 1).trim().toLowerCase();
    if (!alias || !target) continue;
    map.set(alias, target);
  }
  return map;
};

const storeDomainAliases = parseStoreDomainAliases();

/** Resolve env alias target for a request hostname (domain or store id), if any. */
export const resolveStoreDomainAliasTarget = (
  domain?: string
): string | undefined => {
  if (!domain) return undefined;
  return storeDomainAliases.get(normalizeStoreDomain(domain));
};

const isPlaceholder = (value: string): boolean =>
  /your_|changeme|example|placeholder/i.test(value);

export const isImageKitConfigured = (): boolean => {
  const { publicKey, privateKey, urlEndpoint } = env.imagekit;
  if (!publicKey || !privateKey || !urlEndpoint) return false;
  if (
    isPlaceholder(publicKey) ||
    isPlaceholder(privateKey) ||
    isPlaceholder(urlEndpoint)
  ) {
    return false;
  }
  return true;
};

export const getApiPublicOrigin = (): string => {
  const fromEnv = process.env.API_PUBLIC_URL?.trim();
  if (fromEnv) return fromEnv.replace(/\/$/, "");
  return `http://localhost:${env.port}`;
};

/**
 * Storefront origin for redirects.
 * Priority: STORE_FRONTEND_URLS[domain] → https://{domain} → PAYMENT_RETURN_URL → FRONTEND_URL
 */
export const getFrontendOrigin = (storeDomain?: string): string => {
  const normalized = storeDomain ? normalizeStoreDomain(storeDomain) : "";

  if (normalized) {
    const mapped = storeFrontendUrls.get(normalized);
    if (mapped) return mapped;

    // Real store domains → build https://domain (skip localhost / bare IPs)
    if (
      !normalized.includes("localhost") &&
      !/^\d{1,3}(\.\d{1,3}){3}$/.test(normalized)
    ) {
      return `https://${normalized}`;
    }
  }

  return (process.env.PAYMENT_RETURN_URL?.trim() || env.frontendUrl).replace(
    /\/$/,
    ""
  );
};

export const getPaymentReturnUrl = (
  orderNumber: string,
  merchantOrderNo: string,
  storeDomain?: string
): string =>
  `${getFrontendOrigin(storeDomain)}/payment-return?order=${encodeURIComponent(
    orderNumber
  )}&mo=${encodeURIComponent(merchantOrderNo)}`;

export const isDsaGatewayConfigured = (): boolean => {
  const { merchantId, privateKey, publicKey, baseUrl } = env.dsaGateway;
  return Boolean(merchantId && privateKey && publicKey && baseUrl);
};

export type RazorpayCredentials = {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
};

const isValidRazorpayPair = (keyId: string, keySecret: string): boolean =>
  Boolean(
    keyId &&
      keySecret &&
      !isPlaceholder(keyId) &&
      !isPlaceholder(keySecret)
  );

/**
 * Per-store Razorpay merchant accounts.
 * Format: domain=keyId|keySecret;domain2=keyId2|keySecret2
 * Example: argenstyle.in=rzp_live_xxx|secretA;clauneck.in=rzp_live_yyy|secretB
 */
const parseStoreRazorpayKeys = (): ReadonlyMap<string, RazorpayCredentials> => {
  const raw = (process.env.STORE_RAZORPAY_KEYS ?? "").trim();
  const map = new Map<string, RazorpayCredentials>();
  if (!raw) return map;

  for (const entry of raw.split(";")) {
    const eqIdx = entry.indexOf("=");
    if (eqIdx <= 0) continue;
    const domain = normalizeStoreDomain(entry.slice(0, eqIdx));
    const rest = entry.slice(eqIdx + 1).trim();
    const pipeIdx = rest.indexOf("|");
    if (!domain || pipeIdx <= 0) continue;
    const keyId = rest.slice(0, pipeIdx).trim();
    const keySecret = rest.slice(pipeIdx + 1).trim();
    if (!isValidRazorpayPair(keyId, keySecret)) continue;
    map.set(domain, {
      keyId,
      keySecret,
      webhookSecret: "",
    });
  }
  return map;
};

const storeRazorpayKeys = parseStoreRazorpayKeys();

const getGlobalRazorpayCredentials = (): RazorpayCredentials | null => {
  const { keyId, keySecret, webhookSecret } = env.razorpay;
  if (!isValidRazorpayPair(keyId, keySecret)) return null;
  return { keyId, keySecret, webhookSecret };
};

/** True if global keys or at least one per-store Razorpay account is configured. */
export const isRazorpayConfigured = (): boolean =>
  Boolean(getGlobalRazorpayCredentials()) || storeRazorpayKeys.size > 0;

/** Credentials for a store domain, falling back to global RAZORPAY_* keys. */
export const resolveRazorpayCredentials = (
  storeDomain?: string
): RazorpayCredentials | null => {
  const normalized = storeDomain ? normalizeStoreDomain(storeDomain) : "";
  if (normalized) {
    const mapped = storeRazorpayKeys.get(normalized);
    if (mapped) {
      return {
        ...mapped,
        // Prefer store-specific webhook secret later; fall back to global for now.
        webhookSecret: mapped.webhookSecret || env.razorpay.webhookSecret,
      };
    }
  }
  return getGlobalRazorpayCredentials();
};

/** Whether STORE_RAZORPAY_KEYS has an explicit entry for this domain. */
export const hasStoreRazorpayMapping = (storeDomain?: string): boolean => {
  if (!storeDomain) return false;
  return storeRazorpayKeys.has(normalizeStoreDomain(storeDomain));
};

/** Domains configured in STORE_RAZORPAY_KEYS (for diagnostics). */
export const listStoreRazorpayDomains = (): string[] =>
  [...storeRazorpayKeys.keys()];

/** Look up credentials by public key_id (e.g. from a saved payment session). */
export const resolveRazorpayCredentialsByKeyId = (
  keyId?: string
): RazorpayCredentials | null => {
  const id = (keyId ?? "").trim();
  if (!id) return null;
  for (const creds of storeRazorpayKeys.values()) {
    if (creds.keyId === id) {
      return {
        ...creds,
        webhookSecret: creds.webhookSecret || env.razorpay.webhookSecret,
      };
    }
  }
  const global = getGlobalRazorpayCredentials();
  if (global?.keyId === id) return global;
  return null;
};

export const isRazorpayConfiguredForDomain = (storeDomain?: string): boolean =>
  Boolean(resolveRazorpayCredentials(storeDomain));

export type CashfreeCredentials = {
  appId: string;
  secretKey: string;
  env: "sandbox" | "production";
};

const isValidCashfreePair = (appId: string, secretKey: string): boolean =>
  Boolean(
    appId &&
      secretKey &&
      !isPlaceholder(appId) &&
      !isPlaceholder(secretKey)
  );

/**
 * Per-store Cashfree merchant accounts (not universal).
 * Format: domain=appId|secretKey;domain2=appId2|secretKey2
 * Example: mineview.in=13987…|cfsk_ma_prod_…
 */
const parseStoreCashfreeKeys = (): ReadonlyMap<string, CashfreeCredentials> => {
  const raw = (process.env.STORE_CASHFREE_KEYS ?? "").trim();
  const map = new Map<string, CashfreeCredentials>();
  if (!raw) return map;

  for (const entry of raw.split(";")) {
    const eqIdx = entry.indexOf("=");
    if (eqIdx <= 0) continue;
    const domain = normalizeStoreDomain(entry.slice(0, eqIdx));
    const rest = entry.slice(eqIdx + 1).trim();
    const pipeIdx = rest.indexOf("|");
    if (!domain || pipeIdx <= 0) continue;
    const appId = rest.slice(0, pipeIdx).trim();
    const secretKey = rest.slice(pipeIdx + 1).trim();
    if (!isValidCashfreePair(appId, secretKey)) continue;
    map.set(domain, {
      appId,
      secretKey,
      env: env.cashfree.env,
    });
  }
  return map;
};

const storeCashfreeKeys = parseStoreCashfreeKeys();

const getGlobalCashfreeCredentials = (): CashfreeCredentials | null => {
  const { appId, secretKey, env: cfEnv } = env.cashfree;
  if (!isValidCashfreePair(appId, secretKey)) return null;
  return { appId, secretKey, env: cfEnv };
};

export const isCashfreeConfigured = (): boolean =>
  Boolean(getGlobalCashfreeCredentials()) || storeCashfreeKeys.size > 0;

export const resolveCashfreeCredentials = (
  storeDomain?: string
): CashfreeCredentials | null => {
  const normalized = storeDomain ? normalizeStoreDomain(storeDomain) : "";
  if (normalized) {
    const mapped = storeCashfreeKeys.get(normalized);
    if (mapped) return mapped;
  }
  return getGlobalCashfreeCredentials();
};

export const hasStoreCashfreeMapping = (storeDomain?: string): boolean => {
  if (!storeDomain) return false;
  return storeCashfreeKeys.has(normalizeStoreDomain(storeDomain));
};

export const listStoreCashfreeDomains = (): string[] =>
  [...storeCashfreeKeys.keys()];

export const resolveCashfreeCredentialsByAppId = (
  appId?: string
): CashfreeCredentials | null => {
  const id = (appId ?? "").trim();
  if (!id) return null;
  for (const creds of storeCashfreeKeys.values()) {
    if (creds.appId === id) return creds;
  }
  const global = getGlobalCashfreeCredentials();
  if (global?.appId === id) return global;
  return null;
};

export const isCashfreeConfiguredForDomain = (storeDomain?: string): boolean =>
  Boolean(resolveCashfreeCredentials(storeDomain));

export type PayuCredentials = {
  key: string;
  salt: string;
  clientId: string;
  clientSecret: string;
  env: "test" | "production";
};

const isValidPayuPair = (key: string, salt: string): boolean =>
  Boolean(key && salt && !isPlaceholder(key) && !isPlaceholder(salt));

/**
 * Per-store PayU merchant accounts (hosted checkout uses key+salt).
 * Format: domain=key|salt|clientId|clientSecret
 * clientId/clientSecret optional (Payment Links / Payouts); leave empty segments if unused.
 * Example: mohdeepshop.in=KMeTu5|saltHere|clientId|clientSecret
 */
const parseStorePayuKeys = (): ReadonlyMap<string, PayuCredentials> => {
  const raw = (process.env.STORE_PAYU_KEYS ?? "").trim();
  const map = new Map<string, PayuCredentials>();
  if (!raw) return map;

  for (const entry of raw.split(";")) {
    const eqIdx = entry.indexOf("=");
    if (eqIdx <= 0) continue;
    const domain = normalizeStoreDomain(entry.slice(0, eqIdx));
    const parts = entry
      .slice(eqIdx + 1)
      .split("|")
      .map((p) => p.trim());
    const [key = "", salt = "", clientId = "", clientSecret = ""] = parts;
    if (!domain || !isValidPayuPair(key, salt)) continue;
    map.set(domain, {
      key,
      salt,
      clientId,
      clientSecret,
      env: env.payu.env,
    });
  }
  return map;
};

const storePayuKeys = parseStorePayuKeys();

const getGlobalPayuCredentials = (): PayuCredentials | null => {
  const { key, salt, clientId, clientSecret, env: payuEnv } = env.payu;
  if (!isValidPayuPair(key, salt)) return null;
  return { key, salt, clientId, clientSecret, env: payuEnv };
};

export const isPayuConfigured = (): boolean =>
  Boolean(getGlobalPayuCredentials()) || storePayuKeys.size > 0;

export const resolvePayuCredentials = (
  storeDomain?: string
): PayuCredentials | null => {
  const normalized = storeDomain ? normalizeStoreDomain(storeDomain) : "";
  if (normalized) {
    const mapped = storePayuKeys.get(normalized);
    if (mapped) return mapped;
  }
  return getGlobalPayuCredentials();
};

export const hasStorePayuMapping = (storeDomain?: string): boolean => {
  if (!storeDomain) return false;
  return storePayuKeys.has(normalizeStoreDomain(storeDomain));
};

export const listStorePayuDomains = (): string[] => [...storePayuKeys.keys()];

export const resolvePayuCredentialsByKey = (
  merchantKey?: string
): PayuCredentials | null => {
  const id = (merchantKey ?? "").trim();
  if (!id) return null;
  for (const creds of storePayuKeys.values()) {
    if (creds.key === id) return creds;
  }
  const global = getGlobalPayuCredentials();
  if (global?.key === id) return global;
  return null;
};

export const isPayuConfiguredForDomain = (storeDomain?: string): boolean =>
  Boolean(resolvePayuCredentials(storeDomain));

export const isSmtpConfigured = (): boolean => {
  const { host, user, pass } = env.smtp;
  if (!host || !user || !pass) return false;
  if (isPlaceholder(host) || isPlaceholder(user) || isPlaceholder(pass)) {
    return false;
  }
  return true;
};

export const isBrevoConfigured = (): boolean => Boolean(env.brevo.apiKey);

/** SMTP preferred; Brevo remains an optional fallback. */
export const isEmailConfigured = (): boolean =>
  isSmtpConfigured() || isBrevoConfigured();

export const getEmailFrom = (): string => {
  return env.smtp.from;
};

export const getEmailFromForDomain = (domain?: string): string => {
  const normalized = domain ? normalizeStoreDomain(domain) : "";

  if (normalized === "casaq.in" && env.smtp.fromCasaq) return env.smtp.fromCasaq;
  if (normalized === "argenstyle.in" && env.smtp.fromArgen) return env.smtp.fromArgen;

  return env.smtp.from;
};

export const DEFAULT_DSA_PAYMENT_LABEL =
  "Pay online (UPI / Card / NetBanking)";

/**
 * Per-store DSA/PayPro gateway IDs.
 * Format: domain=gatewayId;domain2=gatewayId2
 * Optional checkout name on the same entry: domain=gatewayId|Label
 * Example: casaq.in=489819;nextrivashop.in=490064|Pine Labs
 */
const parseStoreDsaGatewayIds = (): {
  ids: ReadonlyMap<string, number>;
  labels: ReadonlyMap<string, string>;
} => {
  const raw = (process.env.STORE_DSA_GATEWAY_IDS ?? "").trim();
  const ids = new Map<string, number>();
  const labels = new Map<string, string>();
  if (!raw) return { ids, labels };

  for (const entry of raw.split(";")) {
    const eqIdx = entry.indexOf("=");
    if (eqIdx <= 0) continue;
    const domain = normalizeStoreDomain(entry.slice(0, eqIdx));
    const rest = entry.slice(eqIdx + 1).trim();
    const pipeIdx = rest.indexOf("|");
    const idRaw = (pipeIdx >= 0 ? rest.slice(0, pipeIdx) : rest).trim();
    const label = (pipeIdx >= 0 ? rest.slice(pipeIdx + 1) : "").trim();
    const id = Number(idRaw);
    if (!domain || !Number.isFinite(id) || id <= 0) continue;
    ids.set(domain, id);
    if (label) labels.set(domain, label);
  }
  return { ids, labels };
};

/**
 * Checkout radio label per store (overrides |label on STORE_DSA_GATEWAY_IDS).
 * Format: domain=Label;domain2=Label2
 * Example: nextrivashop.in=Pine Labs;brosshop.in=Pine Labs
 */
const parseStoreDsaGatewayLabels = (): ReadonlyMap<string, string> => {
  const raw = (process.env.STORE_DSA_GATEWAY_LABELS ?? "").trim();
  const map = new Map<string, string>();
  if (!raw) return map;

  for (const entry of raw.split(";")) {
    const eqIdx = entry.indexOf("=");
    if (eqIdx <= 0) continue;
    const domain = normalizeStoreDomain(entry.slice(0, eqIdx));
    const label = entry.slice(eqIdx + 1).trim();
    if (domain && label) map.set(domain, label);
  }
  return map;
};

const { ids: storeDsaGatewayIds, labels: storeDsaLabelsFromIds } =
  parseStoreDsaGatewayIds();
const storeDsaGatewayLabels = parseStoreDsaGatewayLabels();

/** PayPro gateway_id for a store domain (from STORE_DSA_GATEWAY_IDS). */
export const getDsaGatewayIdForDomain = (domain?: string): number | undefined => {
  if (!domain) return undefined;
  return storeDsaGatewayIds.get(normalizeStoreDomain(domain));
};

/** Checkout display name for the DSA / PayPro / Pine Labs option. */
export const getDsaGatewayLabelForDomain = (domain?: string): string => {
  const normalized = domain ? normalizeStoreDomain(domain) : "";
  if (normalized) {
    const fromLabels = storeDsaGatewayLabels.get(normalized);
    if (fromLabels) return fromLabels;
    const fromIds = storeDsaLabelsFromIds.get(normalized);
    if (fromIds) return fromIds;
  }
  const fallback = (process.env.DSA_PAYMENT_LABEL ?? "").trim();
  return fallback || DEFAULT_DSA_PAYMENT_LABEL;
};

/**
 * Resolve which PayPro gateway_id to use for a payment create.
 * Priority: explicit request id → store domain map → GATEWAY_ID → DSA_GATEWAY_IDS[0] → legacy default.
 */
export const resolveDsaGatewayId = (input?: {
  gatewayId?: number;
  storeDomain?: string;
}): number => {
  if (
    Number.isFinite(input?.gatewayId) &&
    (input!.gatewayId as number) > 0
  ) {
    return input!.gatewayId as number;
  }

  const fromDomain = getDsaGatewayIdForDomain(input?.storeDomain);
  if (fromDomain) return fromDomain;

  if (env.dsaGateway.gatewayId && env.dsaGateway.gatewayId > 0) {
    return env.dsaGateway.gatewayId;
  }

  const list = env.dsaGateway.gatewayIds ?? [];
  if (list[0] && list[0] > 0) return list[0];

  return 489783;
};

/**
 * Per-store "new order" notification inboxes (in addition to ADMIN_EMAIL).
 * Format: domain=email1,email2;domain2=email3
 */
const parseStoreOrderAdminEmails = (): ReadonlyMap<string, readonly string[]> => {
  const raw = (process.env.STORE_ORDER_ADMIN_EMAILS ?? "").trim();
  const map = new Map<string, string[]>();
  if (!raw) return map;

  for (const entry of raw.split(";")) {
    const eqIdx = entry.indexOf("=");
    if (eqIdx <= 0) continue;
    const domain = normalizeStoreDomain(entry.slice(0, eqIdx));
    const emails = entry
      .slice(eqIdx + 1)
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    if (domain && emails.length) {
      map.set(domain, emails);
    }
  }
  return map;
};

const storeOrderAdminEmails = parseStoreOrderAdminEmails();

export const getStoreOrderAdminEmails = (domain?: string): string[] => {
  if (!domain) return [];
  const normalized = normalizeStoreDomain(domain);
  return [...(storeOrderAdminEmails.get(normalized) ?? [])];
};

/** Global admin + any store-specific order notification emails (deduped). */
export const getOrderAdminNotificationRecipients = (domain?: string): string[] => {
  const recipients = new Set<string>();
  const globalAdmin = env.smtp.adminEmail.trim().toLowerCase();
  if (globalAdmin) recipients.add(globalAdmin);
  for (const email of getStoreOrderAdminEmails(domain)) {
    recipients.add(email);
  }
  return [...recipients];
};

/** Emails are off until EMAIL_ENABLED=true and SMTP (or Brevo) is configured. */
export const isEmailEnabled = (): boolean =>
  env.emailEnabled && isEmailConfigured();

/** Startup / forgot-password diagnostics — never logs SMTP_PASS. */
export const logEmailEnvDiagnostics = (context: string): void => {
  const prefer = process.env.EMAIL_TRANSPORT?.trim().toLowerCase();
  const transport =
    prefer === "brevo" && isBrevoConfigured()
      ? "brevo"
      : isSmtpConfigured()
        ? "smtp"
        : isBrevoConfigured()
          ? "brevo"
          : "none";

  console.log(`[email-env][${context}]`, {
    NODE_ENV: env.nodeEnv,
    EMAIL_ENABLED_RAW: process.env.EMAIL_ENABLED ?? "(unset)",
    emailEnabledParsed: env.emailEnabled,
    EMAIL_TRANSPORT: prefer ?? "(unset)",
    emailTransport: transport,
    isEmailConfigured: isEmailConfigured(),
    isEmailEnabled: isEmailEnabled(),
    isSmtpConfigured: isSmtpConfigured(),
    SMTP_HOST: env.smtp.host || "(unset)",
    SMTP_PORT: env.smtp.port,
    SMTP_USER_SET: Boolean(env.smtp.user),
    SMTP_PASS_SET: Boolean(env.smtp.pass),
    BREVO_API_KEY_SET: Boolean(env.brevo.apiKey),
    EMAIL_FROM: env.smtp.from,
    EMAIL_FROM_CASAQ: env.smtp.fromCasaq,
    EMAIL_FROM_ARGEN: env.smtp.fromArgen,
    ADMIN_EMAIL: env.smtp.adminEmail,
    STORE_ORDER_ADMIN_EMAILS: process.env.STORE_ORDER_ADMIN_EMAILS ?? "(unset)",
    storeOrderAdminDomains: [...storeOrderAdminEmails.keys()],
  });
};
