// How long a request to Google may take. With no limit, one that is never answered (a dead link, a Mac that slept, a
// network that swallows what is sent) holds its caller for ever: a save, Quit, a run and its lock.
//
// A request given up fails as a lost connection does (ETIMEDOUT), so everything that asks what a failed write left
// behind (refusedByGoogle, google-errors.ts) says of it that it isn't known.

import { Readable } from "node:stream";
import type { OAuth2ClientOptions } from "google-auth-library";

/** The longest a request may take, its answer read whole, in milliseconds. */
export interface TimeLimits {
  /** A GET, for each try: the client sends one again twice by itself, so its caller waits about three times this. */
  read: number;
  /** Every other call. It is sent once. */
  write: number;
  /** One that sends a file. It is sent once. */
  upload: number;
  /** The sign-in's code and each refresh of the token, for each try. The sign-in library sends one again twice too. */
  token: number;
}

/**
 * Google ends a Sheets request it has worked on for 180 s (developers.google.com/workspace/sheets/api/limits). So a write
 * to a sheet given up after 240 s, with a minute for the way there, isn't still being worked on when a run lets go of its
 * lock. Drive and Gmail promise no such end: a file's move or a label given up can still land after that.
 */
export const TIME_LIMITS: TimeLimits = { read: 30_000, write: 240_000, upload: 600_000, token: 30_000 };

/**
 * A file's download, for all its tries: a scan, an export or an email's attachment. They are a few MB, so one that takes
 * longer has stalled. Whoever downloads gives it as the request's own signal.
 */
export const DOWNLOAD_MS = 120_000;

/** The place Google's client has for a function around each try of a request. */
type Adapter = NonNullable<NonNullable<OAuth2ClientOptions["transporterOptions"]>["adapter"]>;

/** Gives up a request of any client made with it once the limit for its kind has passed. */
export function timeLimit(limits: Omit<TimeLimits, "token">): Adapter {
  return async (request, send) => {
    // Its caller has a limit of its own for it: a file's download (DOWNLOAD_MS).
    if (request.signal) return send(request);
    const isRead = (request.method ?? "GET").toUpperCase() === "GET";
    const sendsFile = (request.body as unknown) instanceof Readable;
    const limitMs = isRead ? limits.read : sendsFile ? limits.upload : limits.write;
    const signal = AbortSignal.timeout(limitMs);
    try {
      const answer = await send({ ...request, signal });
      answer.config = request;
      return answer;
    } catch (err) {
      if (!signal.aborted) throw err;
      throw Object.assign(new Error(`No answer from Google within ${limitMs / 1000} s`), { code: "ETIMEDOUT" });
    }
  };
}
