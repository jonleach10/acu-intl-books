// amazon.de page URLs and how to tell where the browser ended up.

export const AMAZON_ORIGIN = "https://www.amazon.de";

const AMAZON_HOSTS = new Set(["www.amazon.de", "amazon.de"]);
const ORDER_ID = /^\d{3}-\d{7}-\d{7}$/;
/** Prime fees and digital orders. */
export const D01_ORDER_ID = /^D01-\d{7}-\d{7}$/;

export const PAGES = {
  transactions: `${AMAZON_ORIGIN}/cpe/yourpayments/transactions`,
  orders: `${AMAZON_ORIGIN}/gp/css/order-history`,
} as const;

export function orderDetailsUrl(orderId: string): string {
  return `${AMAZON_ORIGIN}/your-orders/order-details?orderID=${checkOrderId(orderId)}`;
}

/** The invoice list the order history's "Invoice" dropdown loads; it opens as a page on its own. */
export function invoicePopoverUrl(orderId: string): string {
  return `${AMAZON_ORIGIN}/your-orders/invoice/popover?orderId=${checkOrderId(orderId)}`;
}

/** The "Printable Order Summary"; for a Prime fee (D01-) it is the only receipt Amazon offers. */
export function orderSummaryUrl(orderId: string): string {
  if (!D01_ORDER_ID.test(orderId)) checkOrderId(orderId);
  return `${AMAZON_ORIGIN}/gp/css/summary/print.html?orderID=${orderId}`;
}

function checkOrderId(orderId: string): string {
  if (!ORDER_ID.test(orderId)) throw new Error(`Not an Amazon order ID: "${orderId}"`);
  return orderId;
}

export type PageKind = "ok" | "signin" | "captcha" | "foreign";

/**
 * Sign-in is any identity page under /ap/ (signin, mfa, cvf, …) or /ax/ (the claim flow
 * Amazon shows after the email step, e.g. /ax/claim/auth).
 */
export function classifyAmazonUrl(url: string): PageKind {
  const parsed = parseAmazonUrl(url);
  if (!parsed) return "foreign";
  const path = parsed.pathname;
  if (/^\/a[px](\/|$)/.test(path)) return "signin";
  if (path.startsWith("/errors/validateCaptcha")) return "captcha";
  return "ok";
}

/** A sign-in is done only when the order history itself has loaded. */
export function isOrderHistoryUrl(url: string): boolean {
  const path = parseAmazonUrl(url)?.pathname ?? "";
  return path.startsWith("/gp/css/order-history") || path.startsWith("/your-orders");
}

/** Cookies that carry the amazon.de sign-in. sess-at-acbde always ends with the browser, so it is not checked. */
const SIGN_IN_COOKIES = ["at-acbde", "x-acbde"];

/**
 * `session-only` means the sign-in ends when the browser closes ("Keep me signed in" was not
 * ticked). Playwright reports a session cookie's `expires` as -1.
 */
export function signInCookieStatus(
  cookies: readonly { name: string; domain: string; expires: number }[],
): "persistent" | "session-only" | "missing" {
  const found = cookies.filter(
    (c) => SIGN_IN_COOKIES.includes(c.name) && (c.domain === "amazon.de" || c.domain.endsWith(".amazon.de")),
  );
  if (!found.some((c) => c.name === "at-acbde")) return "missing";
  return found.some((c) => c.expires === -1) ? "session-only" : "persistent";
}

export interface SnapshotTarget {
  url: string;
  /** Filename-safe, used for fixtures-private/<date>-<name>.html */
  name: string;
}

/** `transactions`, `orders`, `order:<id>`, `invoice:<id>`, or a full amazon.de URL. */
export function resolveSnapshotTarget(arg: string): SnapshotTarget {
  if (arg === "transactions" || arg === "orders") return { url: PAGES[arg], name: arg };
  if (arg.startsWith("order:")) {
    const id = arg.slice("order:".length);
    return { url: orderDetailsUrl(id), name: `order-${id}` };
  }
  if (arg.startsWith("invoice:")) {
    const id = arg.slice("invoice:".length);
    return { url: invoicePopoverUrl(id), name: `invoice-${id}` };
  }
  const parsed = parseAmazonUrl(arg);
  if (!parsed) {
    throw new Error(`Not an amazon.de page: "${arg}". Use transactions, orders, order:<id>, invoice:<id> or a URL.`);
  }
  const slug = parsed.pathname
    .toLowerCase()
    .split("/")
    .map((s) => s.replace(/[^a-z0-9-]/g, ""))
    .filter(Boolean)
    .join("-");
  return { url: arg, name: slug || "home" };
}

function parseAmazonUrl(url: string): URL | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && AMAZON_HOSTS.has(parsed.hostname) ? parsed : null;
  } catch {
    return null;
  }
}
