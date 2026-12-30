// A scene's server on 127.0.0.1 (docs/sandbox.md, Stage 2): listening only while the scene runs, and closed however
// the scene ends. A server left listening would keep sandbox:shots from exiting (pr-review of 4059ce1).

import { createServer } from "node:net";
import type { Hono } from "hono";
import { LOOPBACK, listenOnLoopback } from "../../app/server/serve";

/** Serves `app` on 127.0.0.1 at `port` while `use` runs, then closes it, open requests and all, even if `use` throws. */
export async function onLoopback<T>(app: Pick<Hono, "fetch">, port: number, use: () => Promise<T>): Promise<T> {
  const server = await listenOnLoopback(app, port);
  try {
    return await use();
  } finally {
    await new Promise<void>((resolve) => {
      if ("closeAllConnections" in server) server.closeAllConnections();
      server.close(() => resolve());
    });
  }
}

/** A port on 127.0.0.1 that nothing listens on now. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, LOOPBACK, () => {
      const address = probe.address();
      probe.close(() =>
        typeof address === "object" && address ? resolve(address.port) : reject(new Error("No free port")),
      );
    });
  });
}
