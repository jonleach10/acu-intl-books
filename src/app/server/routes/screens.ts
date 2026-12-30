// The screens (assets.ts), last in the list: an /api/* address no route took is not found, and every other address
// gets a built file, or the screen.

import type { RouteModule } from "../routes";

export const screensRoutes: RouteModule = {
  name: "screens",
  mount(app, { opts }) {
    app.all("/api/*", (c) => c.notFound());

    app.get("*", async (c) => {
      const path = c.req.path.replace(/^\/+/, "");
      // A page address (no file extension) gets the screen, which shows the page itself.
      const asset = /\.[a-z0-9]+$/i.test(path) ? await opts.screens.get(path) : await opts.screens.get("index.html");
      if (asset === null) return c.notFound();
      return c.body(asset.body, 200, { "Content-Type": asset.type });
    });
  },
};
