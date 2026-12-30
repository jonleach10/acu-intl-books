// Starts the local app from a launch: both entry points call it. index.ts (npm run app, from a checkout) gives it
// config.json's program and the checkout's paths; main.ts (the installed app) gives it the app's home's paths.
// Every path comes in as a value, so nothing here knows which of the two started it.
//
// The lifetime: Quit and the idle stop end this process. The installed app also gives `installed`: the
// launcher's files for this launch. The server then writes run/server.json once it listens (launch.sh waits for it,
// and a second launch opens its link), takes another port when the usual one is in use, reads what the update check
// found (run/update.json) and the release's notes (changes.json), and removes server.json when it stops.

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { userInfo } from "node:os";
import type { Hono } from "hono";
import { checkProductionAllowed } from "../../shared/config";
import type { GoogleTarget } from "../../shared/google/clients";
import type { Program } from "../../shared/program";
import { macText } from "../../shared/reading/mac-text-program";
import { macPictures } from "../../shared/reading/picture-program";
import { realPorts } from "../../shared/real-ports";
import { realThisMac } from "../../shared/run-lock/real";
import { macScanDisk } from "../../tools/receipts-inbox/scan-disk";
import { signatureAt } from "../../tools/receipts-inbox/signature-file";
import { createApp } from "./app";
import { diskAssets } from "./assets";
import { keepAwake } from "./keep-awake";
import { type LifetimeOptions, parseChanges, parseUpdate, serverJsonText, type StopReason } from "./lifetime";
import { reportsInDrive } from "./report-drive";
import { diskReportFiles } from "./report-files";
import { launchLink, listenOnLoopback, makeLaunchToken } from "./serve";
import type { SetupOptions } from "./setup";

export interface AppLaunch {
  /** The launch program: it says where the tool spreadsheet is, and the app reads Settings there. */
  program: Program;
  /** Read production's tool spreadsheet rather than the test copy's. */
  production: boolean;
  port: number;
  /** The built screens' folder, holding index.html. */
  screens: string;
  /** The OAuth client and the stored token the app signs in to Google with. It never prompts. */
  signIn: { oauthClient: string; googleToken: string };
  /** The app's own Amazon profile, never support's CLI one. */
  appAmazonProfile: string;
  /**
   * Where a run keeps its files on this Mac: the data folder's cache when installed, the checkout's downloads/ under
   * npm run app. It may not be there yet: what saves a file makes its folder.
   */
  workFolder: string;
  /**
   * Where the reports the admin sends to support are kept on this Mac: logs/problem-reports/ when installed, the
   * checkout's problem-reports/ under npm run app. The first one sent makes it.
   */
  problemReports: string;
  /**
   * The picture of the signature that goes on a Missing Receipt Form: signature.png in the data folder when installed, and in
   * the checkout's .secrets/ under npm run app. Support puts it there; without it no form can be made.
   */
  signature: string;
  /** The folder the app's code is in, the release or the checkout: a problem report names a place from here. */
  codeRoot: string;
  log: (line: string) => void;
  /** The installed app's launcher files (paths.ts: `run`, and the release's changes.json). Absent for npm run app. */
  installed?: InstalledFiles;
  /** The installed app's first run (setup.ts): its Google sign-in, the Drive search and the data folder. */
  setup?: SetupOptions;
  /**
   * Where the app's Google ports send their requests: a test's Google stand-in on loopback (clients.ts). Google itself
   * when absent; neither entry point sets it.
   */
  google?: GoogleTarget;
}

export interface InstalledFiles {
  /** run/server.json: written once listening, `{ v, pid, port, url }` (serverJsonText), 0600; removed on stop. */
  serverJson: string;
  /** run/update.json, written by launch.sh before the server starts. */
  updateJson: string;
  /** The release's changes.json. */
  changesJson: string;
}

/** Builds the real ports and the server, listens on the loopback address, and gives the launch link. */
export async function startApp(launch: AppLaunch): Promise<string> {
  // My Drive mode has no production: refused at launch, before the app listens or calls Google.
  checkProductionAllowed(launch.program, launch.production);
  const token = makeLaunchToken();
  // The app is made once the port is known (its Host and Origin checks name it); the server asks it for every request.
  let app: Pick<Hono, "fetch"> | null = null;
  const fetch: Hono["fetch"] = (req, env, ctx) => app!.fetch(req, env, ctx);
  const server = await listenFirstFree({ fetch }, launch.installed ? [launch.port, 0] : [launch.port]);
  const port = (server.address() as AddressInfo).port;

  const stop = (why: StopReason): void => {
    launch.log(why === "quit" ? "Quit: the app is stopping." : "No request for 30 minutes: the app is stopping.");
    if (launch.installed) rmSync(launch.installed.serverJson, { force: true });
    // The answer to Quit goes out first; then open connections close and the process ends.
    setTimeout(() => {
      if ("closeAllConnections" in server) server.closeAllConnections();
      server.close(() => process.exit(0));
    }, 100).unref();
  };

  const lifetime: LifetimeOptions = {
    now: Date.now,
    exit: stop,
    update: launch.installed ? parseUpdate(readOrNull(launch.installed.updateJson)) : null,
    changes: launch.installed ? parseChanges(readOrNull(launch.installed.changesJson)) : [],
    every: (ms, fn) => void setInterval(fn, ms).unref(),
  };

  app = createApp({
    token,
    port,
    person: { name: userInfo().username },
    program: launch.program,
    ports: (p) =>
      realPorts(p, undefined, {
        ...launch.signIn,
        appAmazonProfile: launch.appAmazonProfile,
        downloads: launch.workFolder,
        ...(launch.google === undefined ? {} : { google: launch.google }),
      }),
    production: launch.production,
    workFolder: launch.workFolder,
    signature: signatureAt(launch.signature),
    receiptsOnThisMac: {
      mac: macText({ codeRoot: launch.codeRoot }),
      disk: macScanDisk,
      pictures: macPictures(),
    },
    reportFiles: diskReportFiles(launch.problemReports),
    reportsInDrive,
    codeRoot: launch.codeRoot,
    screens: diskAssets(launch.screens),
    log: launch.log,
    thisMac: realThisMac(),
    lifetime,
    // Not beside a test's Google stand-in: nothing real is started there.
    ...(launch.google === undefined ? { keepAwake: keepAwake(launch.log) } : {}),
    setup: launch.setup,
  });

  const link = launchLink(port, token);
  if (launch.installed) {
    writeFileSync(launch.installed.serverJson, serverJsonText({ pid: process.pid, port, url: link }), { mode: 0o600 });
  }
  return link;
}

/** Listens on the first port that is free; 0 lets the system pick one. */
async function listenFirstFree(app: Pick<Hono, "fetch">, ports: number[]) {
  for (const [i, port] of ports.entries()) {
    try {
      return await listenOnLoopback(app, port);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE" || i === ports.length - 1) throw err;
    }
  }
  throw new Error("No port to listen on.");
}

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
