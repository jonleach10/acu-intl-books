// A scene's app for the shots tests (docs/sandbox.md, Stage 2): staged on a made-up temp root, and sent requests
// in-process as the admin's browser sends them after the launch link. No socket and no browser.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { memoryAssets } from "../../src/app/server/assets";
import { type Setup, stageScene, type Stage } from "../../src/sandbox/shots/stage";

const PORT = 4391;
const TOKEN = "shots-test-token";
const HOST = `127.0.0.1:${PORT}`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** The scene's app on a fresh sandbox run of seed 1. */
export async function staged(setup: Setup): Promise<Stage> {
  const root = mkdtempSync(join(tmpdir(), "shots-root-"));
  roots.push(root);
  return stageScene(setup, { seed: 1, root, port: PORT, token: TOKEN, screens: memoryAssets({}) });
}

export interface Opened {
  get(path: string): Promise<Response>;
  post(path: string, body?: unknown): Promise<Response>;
  /** A file as the page sends it. */
  postForm(path: string, body: FormData): Promise<Response>;
}

/** The admin's browser after the launch link: GETs and POSTs with the cookie, as the screens send them. */
export async function opened(stage: Stage): Promise<Opened> {
  const launch = await stage.app.request(`/?token=${TOKEN}`, { headers: { host: HOST } });
  const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
  return {
    get: async (path) => stage.app.request(path, { headers: { host: HOST, cookie } }),
    post: async (path, body) =>
      stage.app.request(path, {
        method: "POST",
        headers: { host: HOST, cookie, origin: `http://${HOST}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    postForm: async (path, body) =>
      stage.app.request(path, {
        method: "POST",
        headers: { host: HOST, cookie, origin: `http://${HOST}` },
        body,
      }),
  };
}
