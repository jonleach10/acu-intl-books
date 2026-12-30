// Every request's headers, then who may use the app (access.ts): only this Mac's browser, with the launch token.

import { identify, onlyThisMac } from "../access";
import type { RouteModule } from "../routes";

/**
 * The screens load their own files only, fonts included (they ship with the app), so the admin's browser
 * contacts no other site. No other page may frame them.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export const accessRoutes: RouteModule = {
  name: "access",
  mount(app, { opts }) {
    app.use(async (c, next) => {
      await next();
      c.header("Content-Security-Policy", CONTENT_SECURITY_POLICY);
      c.header("X-Content-Type-Options", "nosniff");
      c.header("Cross-Origin-Resource-Policy", "same-origin");
      c.header("Referrer-Policy", "no-referrer");
      c.header("Cache-Control", "no-store");
    });
    app.use(onlyThisMac(opts.port));
    app.use(identify(opts));
  },
};
