// node server/index.js --home <home> [--port <n>]
//
// The installed app's entry point: the release's server/index.js is this file, bundled (vite.server.config.ts).
// The launcher starts it with the app's home, ~/Library/Application Support/ACU Intl Books. It takes the screens and the
// OAuth client from its own release, and the token, the Amazon profile and the picked tool spreadsheet from the data
// folder (paths.ts). It never reads config.json, .secrets or .profiles, and never signs in by itself: with no token or
// no pick yet, the screens show first run (setup.ts), where the admin signs in and picks. A release that holds
// rehearsal.json starts on the demo world instead of the program's shared drive (rehearsal.ts).
// A thin entry point, as index.ts: it builds first run's real ports (the Drive search's logic is setup.ts's
// searchToolSpreadsheets, given googleClients' drive.files), and startApp (start.ts) builds the app's ports and the server
// and listens.

import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { APP_NAME } from "../../shared/app-name";
import { checkSignIn, getAuthClient, runInteractiveAuth } from "../../shared/google/auth";
import { googleClients } from "../../shared/google/clients";
import { keptSignIn } from "./kept-sign-in";
import { appPaths, installedLaunch, releaseFiles } from "./paths";
import { installedProgram, REHEARSAL_FILE } from "./rehearsal";
import { parsePickedFile, pickedFileText, searchToolSpreadsheets, type SetupOptions } from "./setup";
import { startApp } from "./start";

/** The release this server is part of: server/index.js sits one folder down. */
const RELEASE = resolve(import.meta.dirname, "..");
const DEFAULT_PORT = 4310;

try {
  const { values: args } = parseArgs({
    options: {
      home: { type: "string" },
      port: { type: "string", default: String(DEFAULT_PORT) },
    },
  });
  if (args.home === undefined) throw new Error("--home is required: the app's folder in Application Support.");
  const port = Number(args.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error("--port must be a whole number from 1024 to 65535");

  const launch = installedLaunch({ home: args.home, release: RELEASE, exists: existsSync });
  if (!launch.ok) throw new Error(launch.problem);
  // One that is there but can't be read, even as a link to nothing, stops the start: a rehearsal never goes on as a
  // release would.
  const rehearsalJson = join(RELEASE, REHEARSAL_FILE);
  const rehearsal = lstatSync(rehearsalJson, { throwIfNoEntry: false }) ? readFileSync(rehearsalJson, "utf8") : null;
  const program = installedProgram(args.home, rehearsal);
  const { run } = appPaths(args.home);
  const { signIn, toolSpreadsheet } = launch;

  const readPicked = () => parsePickedFile(existsSync(toolSpreadsheet) ? readFileSync(toolSpreadsheet, "utf8") : null);
  const setup: SetupOptions = {
    ports: {
      checkSignIn: () => checkSignIn(signIn),
      // The admin's own browser: the app opens it, and first run's screen offers the link too.
      signIn: (onUrl, stillWanted) =>
        runInteractiveAuth(signIn, {
          stillWanted,
          onUrl: (url) => {
            onUrl(url);
            execFile("open", [url], () => {});
          },
        }),
      findToolSpreadsheets: async () => searchToolSpreadsheets(googleClients(await getAuthClient(signIn)).drive.files),
    },
    data: {
      hasToken: () => existsSync(signIn.googleToken),
      ...keptSignIn(signIn.googleToken, readPicked),
      readPicked,
      writePicked: (id) => {
        mkdirSync(dirname(toolSpreadsheet), { recursive: true });
        writeFileSync(toolSpreadsheet, pickedFileText(id), { mode: 0o600 });
      },
    },
  };

  const link = await startApp({
    // The picked tool spreadsheet's own Settings decide production or the test copy.
    program,
    production: false,
    port,
    screens: launch.screens,
    signIn,
    appAmazonProfile: launch.appAmazonProfile,
    workFolder: launch.workFolder,
    problemReports: launch.problemReports,
    signature: launch.signature,
    codeRoot: launch.codeRoot,
    log: (line) => console.error(line),
    installed: {
      serverJson: run.serverJson,
      updateJson: run.updateJson,
      changesJson: releaseFiles(RELEASE).changesJson,
    },
    setup,
  });
  console.log(`${APP_NAME} is running${rehearsal === null ? "" : " as a rehearsal, on the demo world"}. Open:`);
  console.log(link);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
