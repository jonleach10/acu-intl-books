// Puts the app on this Mac's loopback address only: nothing else on the network can reach it.

import { randomBytes } from "node:crypto";
import { serve, type ServerType } from "@hono/node-server";
import type { Hono } from "hono";

/** The only address the server listens on. */
export const LOOPBACK = "127.0.0.1";

/** A fresh token for one launch: 32 random bytes, safe in a URL. */
export function makeLaunchToken(): string {
  return randomBytes(32).toString("base64url");
}

/** The link the launcher opens: the app's address with this launch's token, which the server swaps for a cookie. */
export function launchLink(port: number, token: string): string {
  return `http://${LOOPBACK}:${port}/?token=${token}`;
}

/** Listens on 127.0.0.1 at `port`, never on another address. Resolves once it is listening. */
export function listenOnLoopback(app: Pick<Hono, "fetch">, port: number): Promise<ServerType> {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, hostname: LOOPBACK, port }, () => resolve(server));
    server.once("error", reject);
  });
}
