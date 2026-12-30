// Who may use the app: only the admin's own browser on this Mac. The server
// listens on 127.0.0.1 only (serve.ts); here every request also needs the token the launcher made at this
// launch, and the person and program come from it. A v2 login replaces the token in `identify`.

import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { APP_NAME } from "../../shared/app-name";
import type { Program } from "../../shared/program";
import type { ProgramRead, ToolSeen } from "./program-source";

/** Who is using the app. v1 has one: the admin at this Mac. */
export interface Person {
  name: string;
}

export interface AccessVariables {
  person: Person;
  /** The launch program; on /api/* routes, the program from Settings (app.ts). */
  program: Program;
  /** Why Settings can't be used, or null: a writing run refuses while there is one. Set on /api/* routes. */
  programProblem: string | null;
  /** The error behind it, when it isn't settings to fix: for the problem a refused start keeps, never an answer. */
  programError: unknown;
  /** The tool spreadsheet as the last read of its Settings found it. Set on /api/* routes. */
  toolSeen: ToolSeen;
  /** What that read found of each setting and what to fix, for the Settings page. Set on /api/* routes. */
  settingsRead: Pick<ProgramRead, "values" | "toFix">;
  /** Set by a route that was asked for a change and began nothing: the request is to come again. */
  beganNothing?: true;
}

/** The cookie that carries the launch token after the launch link. */
export const TOKEN_COOKIE = "books-token";

export const NO_TOKEN = `This page needs the link the launcher opens. Open ${APP_NAME} from the Dock.`;

export const NOT_THIS_MAC = `${APP_NAME} answers only this Mac's own browser. Open ${APP_NAME} from the Dock on this Mac.`;

/** The names this Mac's browser may use for the server. */
const LOOPBACK_NAMES = ["127.0.0.1", "localhost"];

/** Methods that only read. Any other needs an Origin header from the app's own page. */
const READS = new Set(["GET", "HEAD"]);

/**
 * Refuses a request whose Host isn't the server's own loopback address and port (a DNS-rebinding page sends
 * its own name), or whose Origin is any other page. A browser leaves Origin off some reads of its own page,
 * so a read may come without one; anything else must name the app's page.
 */
export function onlyThisMac(port: number): MiddlewareHandler {
  const hosts = new Set(LOOPBACK_NAMES.map((name) => `${name}:${port}`));
  const origins = new Set(LOOPBACK_NAMES.map((name) => `http://${name}:${port}`));
  return async (c, next) => {
    const host = c.req.header("host");
    if (host === undefined || !hosts.has(host.toLowerCase())) return c.text(NOT_THIS_MAC, 403);
    const origin = c.req.header("origin");
    if (origin === undefined ? !READS.has(c.req.method) : !origins.has(origin.toLowerCase()))
      return c.text(NOT_THIS_MAC, 403);
    await next();
  };
}

/** True when the two tokens are the same, compared in constant time. */
function sameToken(given: string, token: string): boolean {
  const digest = (s: string): Buffer => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(given), digest(token));
}

/**
 * The one middleware that turns a request into a person and a program. The launcher opens
 * `/?token=<token>`: a matching token becomes an HttpOnly, same-site cookie and the browser goes on to the
 * page without the token in its address. After that the cookie must carry the token. Anything else is refused.
 */
export function identify(opts: { token: string; person: Person; program: Program }): MiddlewareHandler<{
  Variables: AccessVariables;
}> {
  return async (c, next) => {
    const launch = c.req.query("token");
    if (launch !== undefined) {
      if (!sameToken(launch, opts.token)) return c.text(NO_TOKEN, 401);
      setCookie(c, TOKEN_COOKIE, opts.token, { path: "/", httpOnly: true, sameSite: "Strict" });
      const url = new URL(c.req.url);
      url.searchParams.delete("token");
      return c.redirect(`${url.pathname}${url.search}`, 303);
    }
    const cookie = getCookie(c, TOKEN_COOKIE);
    if (cookie === undefined || !sameToken(cookie, opts.token)) return c.text(NO_TOKEN, 401);
    c.set("person", opts.person);
    c.set("program", opts.program);
    c.set("programProblem", null);
    c.set("programError", undefined);
    c.set("toolSeen", { state: "none" });
    c.set("settingsRead", {});
    await next();
  };
}
