// Keeps the addresses of Amazon's pages out of the app. An error from Amazon can hold the address the browser ended up
// at, a host's name or a page's own words, in its message, its stack or an error it wraps. The command line prints it,
// for support. In the app it could reach a run's line, a kept problem, a log line or a result. So a run asks Amazon only
// through the port `withoutAddresses` gives, whose errors are told in the app's words: what kind of error it is and
// where in the code, never its text. The sign-in window's errors are for support alone, and keep their text with its
// addresses cut: in the server's log, or, when the window didn't open, in the kept problem.

import { PlainError } from "../../shared/plain-error";
import type { AmazonSession } from "../../shared/ports";
import { AmazonSessionError, type SessionErrorKind } from "../../tools/amazon-receipts/amazon/errors";

/** Any address with a scheme, chrome-error:// included, but a file://, which is where a stack says the code is. */
const ADDRESS = /(?<![a-z0-9+.-])(?!file:)[a-z][a-z0-9+.-]*:\/\/[^\s"<>]+/gi;
/** Playwright's list of what it did, after its message: addresses, and a request's headers with its cookies. */
const CALL_LOG = "Call log:";
/** A line of a stack that names a place in the code. */
const FRAME = /^\s+at /;
/** An error's name and its code, each only when it looks like one. */
const NAME = /^[A-Za-z][A-Za-z0-9]{0,40}$/;
const CODE = /^[A-Z][A-Z_]{2,30}$/;
/** How deep a wrapped error's causes are kept; any below are dropped. */
const MAX_CAUSES = 5;

/** What Amazon showed, in place of a session error's own text. */
const SHOWED: Record<SessionErrorKind, string> = {
  signin: "Amazon asked for a sign-in",
  captcha: "Amazon asked for a CAPTCHA",
  foreign: "Amazon showed a page the app doesn't know",
};

/** The text with every address cut, and Playwright's call log dropped. */
export function cutAddresses(text: string): string {
  const log = text.indexOf(CALL_LOG);
  return (log < 0 ? text : text.slice(0, log).trimEnd()).replace(ADDRESS, "(address)");
}

/**
 * The error as a run may have it: a new one, in the app's words. It keeps what tells errors apart (a session error's
 * kind, the name, the status and the code), the places in the code, and what it wraps in the same way.
 */
export function cleanAmazonError(err: unknown, depth = 0): Error {
  const { name, code, status, stack, cause } = factsOf(err);
  const session = err instanceof AmazonSessionError ? err.kind : null;
  const what = code ?? name;
  const message = session ? SHOWED[session] : `Amazon couldn't be read${what === "Error" ? "" : ` (${what})`}`;
  const clean = session ? new AmazonSessionError(message, session) : new PlainError(message);
  clean.name = name;
  clean.stack = [`${name}: ${message}`, ...frames(stack)].join("\n");
  if (cause != null && depth < MAX_CAUSES) clean.cause = cleanAmazonError(cause, depth + 1);
  return Object.assign(clean, code === null ? {} : { code }, status === null ? {} : { status });
}

/** What may be known of an error, or of anything else thrown. Nothing, when it can't be read. */
function factsOf(err: unknown): {
  name: string;
  code: string | null;
  status: number | null;
  stack: string;
  cause: unknown;
} {
  const none = { name: "Error", code: null, status: null, stack: "", cause: undefined };
  if (typeof err !== "object" || err === null) return none;
  try {
    const { name, code, status, stack, cause } = err as Record<string, unknown>;
    return {
      name: typeof name === "string" && NAME.test(name) ? name : "Error",
      code: typeof code === "string" && CODE.test(code) ? code : null,
      status: typeof status === "number" ? status : null,
      stack: typeof stack === "string" ? stack : "",
      cause,
    };
  } catch {
    return none;
  }
}

/** The stack's last lines that name a place, without the message before them, which can run over several lines. */
function frames(stack: string): string[] {
  const lines = stack.split("\n");
  let first = lines.length;
  while (first > 0 && FRAME.test(lines[first - 1]!)) first--;
  return lines.slice(first).map(cutAddresses);
}

/** A run's Amazon, opened with `open`. Every error comes in cleaned, one from opening it too. */
export async function withoutAddresses(open: () => Promise<AmazonSession>): Promise<AmazonSession> {
  const clean = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (err) {
      throw cleanAmazonError(err);
    }
  };
  const session = await clean(open);
  const { port } = session;
  return {
    port: {
      collectTransactions: (since) => clean(() => port.collectTransactions(since)),
      loadOrderDocuments: (orderId) => clean(() => port.loadOrderDocuments(orderId)),
      downloadSummary: (orderId) => clean(() => port.downloadSummary(orderId)),
    },
    close: () => session.close(),
  };
}
