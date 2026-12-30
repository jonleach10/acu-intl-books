// The PWA layer: a web manifest, so the admin's browser can install the app
// with its own window and a Dock icon. The icons are the screens' own files (src/app/web/public/, which Vite copies
// into the build), and the screens' index.html links the manifest with its cookie (crossorigin="use-credentials"),
// as every request to the app needs the launch token. No service worker: the app works only while its server runs.
//
// The launcher stays the way to start the app: an installed window opens the app's address, which answers only
// while the server runs and only with this launch's cookie, so after a Quit or the idle stop the admin opens the
// launcher again.

import { APP_NAME } from "../../../shared/app-name";
import type { RouteModule } from "../routes";

/** The colours are the design system's: Riding Green for the window's bar, antique cream behind the screens. */
export const WEB_MANIFEST = {
  name: APP_NAME,
  short_name: APP_NAME,
  description: "Keeps the program's finance sheet complete.",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#f2ebdd",
  theme_color: "#263b2e",
  icons: [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
  ],
} as const;

export const pwaRoutes: RouteModule = {
  name: "pwa",
  mount(app) {
    app.get("/manifest.webmanifest", (c) =>
      c.body(JSON.stringify(WEB_MANIFEST), 200, { "Content-Type": "application/manifest+json" }),
    );
  },
};
