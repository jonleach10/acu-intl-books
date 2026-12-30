// Nothing uses this any more: the app has the Cash tab's routes itself (src/app/server/routes.ts). To be taken out.

import { Hono } from "hono";
import { appContext, type AppOptions, type createApp } from "../app/server/app";
import { ROUTES } from "../app/server/routes";
import { cashRoutes } from "../app/server/routes/cash";
import { screensRoutes } from "../app/server/routes/screens";

export function appWithCash(opts: AppOptions): ReturnType<typeof createApp> {
  const app: ReturnType<typeof createApp> = new Hono();
  const ctx = appContext(opts);
  for (const routes of ROUTES) {
    // The screens answer every address that no route before them took.
    if (routes === screensRoutes) cashRoutes.mount(app, ctx);
    routes.mount(app, ctx);
  }
  return app;
}
