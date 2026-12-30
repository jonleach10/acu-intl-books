// A scene's server (docs/sandbox.md, Stage 2) must close however the scene ends. A server left listening keeps
// sandbox:shots from exiting, so a crashed browser would hang the command instead of failing it (pr-review of 4059ce1).

import { createServer } from "node:net";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { LOOPBACK } from "../src/app/server/serve";
import { freePort, onLoopback } from "../src/sandbox/shots/serve-scene";

function canListen(port: number): Promise<boolean> {
  return new Promise((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.listen(port, LOOPBACK, () => probe.close(() => done(true)));
  });
}

const app = new Hono().get("/", (c) => c.text("the app"));

describe("onLoopback", () => {
  it("serves the app on 127.0.0.1 while the scene runs, then closes", async () => {
    const port = await freePort();
    const body = await onLoopback(app, port, async () => (await fetch(`http://${LOOPBACK}:${port}/`)).text());
    expect(body).toBe("the app");
    expect(await canListen(port)).toBe(true);
  });

  it("closes when the scene throws, as when the browser can't open a page, and passes the error on", async () => {
    const port = await freePort();
    await expect(
      onLoopback(app, port, async () => {
        throw new Error("browser.newContext: Target page, context or browser has been closed");
      }),
    ).rejects.toThrow(/has been closed/);
    expect(await canListen(port)).toBe(true);
  });

  it("closes with a request still open, as a run's event stream is", async () => {
    const port = await freePort();
    const streaming = new Hono().get("/events", (c) =>
      c.body(new ReadableStream({ start: () => undefined }), 200, { "Content-Type": "text/event-stream" }),
    );
    const open = new AbortController();
    await onLoopback(streaming, port, async () => {
      await fetch(`http://${LOOPBACK}:${port}/events`, { signal: open.signal });
    });
    open.abort();
    expect(await canListen(port)).toBe(true);
  });
});
