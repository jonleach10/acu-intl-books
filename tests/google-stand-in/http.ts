// What every face of the Google stand-in shares: one call as it arrived, the error it answers with (in Google's own
// JSON shape, so googleapis reads it as it reads Google's), and the parameter check that refuses what a face doesn't
// know. Synthetic data only.

/** One API call as the stand-in received it. */
export interface Call {
  method: string;
  /** The path, decoded, such as `/drive/v3/files/abc`. */
  path: string;
  params: URLSearchParams;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/** What a face answers: JSON, or bytes with their type (a media download). */
export type Answer = { status?: number; json: unknown } | { status?: number; bytes: Uint8Array; type: string };

/** An error the stand-in answers with, as Google words its JSON errors. */
export class GoogleError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly reason: string = REASONS[status] ?? "badRequest",
  ) {
    super(message);
  }

  body(): unknown {
    return {
      error: {
        code: this.status,
        message: this.message,
        errors: [{ message: this.message, domain: "global", reason: this.reason }],
        status: STATUSES[this.status] ?? "INVALID_ARGUMENT",
      },
    };
  }
}

const REASONS: Record<number, string> = {
  400: "badRequest",
  401: "authError",
  404: "notFound",
  409: "conflict",
  429: "rateLimitExceeded",
};
const STATUSES: Record<number, string> = {
  400: "INVALID_ARGUMENT",
  401: "UNAUTHENTICATED",
  404: "NOT_FOUND",
  409: "ALREADY_EXISTS",
  429: "RESOURCE_EXHAUSTED",
};

/** The stand-in doesn't support something a call asked for: the test that sent it fails, naming it. */
export class Unsupported extends GoogleError {
  constructor(what: string) {
    super(400, `The Google stand-in doesn't support ${what}`);
  }
}

export const notFound = (what: string): GoogleError => new GoogleError(404, what);

/**
 * Refuses a parameter the endpoint's face doesn't read, so a new parameter in the code fails a test rather than being
 * ignored. `fields` is taken everywhere: the stand-in answers every field, which a client reads safely.
 */
export function onlyParams(call: Call, allowed: readonly string[]): void {
  for (const name of new Set(call.params.keys())) {
    if (name !== "fields" && !allowed.includes(name)) {
      throw new Unsupported(`the parameter ${name} on ${call.method} ${call.path}`);
    }
  }
}

/** The call's JSON body; an empty body is {}. */
export function jsonBody<T>(call: Call): T {
  const text = call.body.toString("utf8");
  if (text.trim() === "") return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new GoogleError(400, `Invalid JSON payload received: ${text.slice(0, 40)}`);
  }
}

/** A whole number parameter, or the default. */
export function intParam(call: Call, name: string, fallback: number): number {
  const raw = call.params.get(name);
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new GoogleError(400, `Invalid value for ${name}: ${raw}`);
  return n;
}

/**
 * One page of a list: at most `pageSize` items and never more than the stand-in's page limit, as Google may give
 * fewer than asked. The token is the next item's index.
 */
export function page<T>(
  items: readonly T[],
  call: Call,
  opts: { sizeParam: string; defaultSize: number; limit: number },
): { items: T[]; nextPageToken?: string } {
  const token = call.params.get("pageToken");
  const start = token === null ? 0 : Number(token.replace(/^p/, ""));
  if (!Number.isInteger(start) || start < 0) throw new GoogleError(400, `Invalid page token: ${token}`);
  const size = Math.min(intParam(call, opts.sizeParam, opts.defaultSize) || opts.defaultSize, opts.limit);
  const end = start + size;
  return { items: items.slice(start, end), ...(end < items.length ? { nextPageToken: `p${end}` } : {}) };
}

/**
 * The parts of a multipart/related body, as googleapis sends a media upload: each part's headers (lower-cased) and its
 * bytes.
 */
export function multipartParts(call: Call): { headers: Record<string, string>; bytes: Buffer }[] {
  const type = String(call.headers["content-type"] ?? "");
  const boundary = /boundary=("?)([^";]+)\1/.exec(type)?.[2];
  if (!/^multipart\/related/i.test(type) || boundary === undefined) {
    throw new Unsupported(`an upload sent as ${type || "no content type"}`);
  }
  const delimiter = Buffer.from(`--${boundary}`);
  const parts: { headers: Record<string, string>; bytes: Buffer }[] = [];
  let at = call.body.indexOf(delimiter);
  while (at !== -1) {
    const start = at + delimiter.length;
    if (call.body.subarray(start, start + 2).toString() === "--") break; // the closing delimiter
    const next = call.body.indexOf(delimiter, start);
    if (next === -1) break;
    const part = call.body.subarray(start, next);
    const split = part.indexOf("\r\n\r\n");
    const head = part.subarray(0, split).toString("utf8");
    let bytes = part.subarray(split + 4);
    if (bytes.subarray(-2).toString() === "\r\n") bytes = bytes.subarray(0, -2);
    const headers: Record<string, string> = {};
    for (const line of head.split("\r\n")) {
      const colon = line.indexOf(":");
      if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }
    parts.push({ headers, bytes: Buffer.from(bytes) });
    at = next;
  }
  return parts;
}
