// Bundled by tests/installed-release.test.ts as a release's server/index.js, then run with plain node and the app's home:
// it builds the app's context from the installed launch, as main.ts and start.ts do, saves a made-up Amazon document in
// a run's folder and keeps two problems, one thrown here and one in a chunk beside it, and prints what came of them. The
// browser is a made-up one that answers one PDF, so nothing is opened and nothing leaves this Mac.

import { resolve } from "node:path";
import type { BrowserContext } from "playwright";
import { appContext } from "../../../src/app/server/app";
import { memoryAssets } from "../../../src/app/server/assets";
import { installedLaunch } from "../../../src/app/server/paths";
import type { Ports } from "../../../src/shared/ports";
import { launchFromDataFolder } from "../../../src/shared/program";
import { downloadDocument } from "../../../src/tools/amazon-receipts/amazon/orders";

const launch = installedLaunch({
  home: process.argv[2]!,
  release: resolve(import.meta.dirname, ".."),
  exists: () => true,
});
if (!launch.ok) throw new Error(launch.problem);

const program = launchFromDataFolder(null);
const app = appContext({
  token: "made-up",
  port: 4321,
  person: { name: "the admin" },
  program,
  ports: () => ({}) as Ports,
  production: false,
  workFolder: launch.workFolder,
  codeRoot: launch.codeRoot,
  screens: memoryAssets({}),
  log: () => {},
  thisMac: { host: "Admin-Mac", pid: 1, processAlive: () => false },
});

const browser = {
  request: { get: async () => ({ ok: () => true, body: async () => Buffer.from("%PDF- made up") }) },
} as unknown as BrowserContext;

function thrownInTheServer(): never {
  throw new Error("CanaryMessageText for Erika Example");
}

function caught(run: () => void): unknown {
  try {
    run();
  } catch (err) {
    return err;
  }
  throw new Error("nothing was thrown");
}

const { thrownInAChunk } = await import("./probe-chunk");
const frames = (run: () => void) => app.problems.recordError(caught(run), { source: "run" }).error!.frames;
const link = { orderId: "302-0000000-0000001", kind: "invoice", url: "https://www.example.org/made-up" } as const;

console.log(
  JSON.stringify({
    saved: (await downloadDocument(browser, link, app.runDeps(program).workFolder)).path,
    server: frames(thrownInTheServer),
    chunk: frames(thrownInAChunk),
  }),
);
