// npm run app [-- --port <n>] [--production]
//
// Starts the local app on 127.0.0.1 for the admin's browser and prints the launch link with this
// launch's token. Reads the test copy unless --production. Build the screens first with npm run app:build.
// config.json gives the launch program, which says where the tool spreadsheet is; the app then reads the program's
// Settings there (program-source.ts).
// A thin entry point: it reads the flags and config.json, and startApp (start.ts) builds the ports and the server and
// listens. The installed app's entry point is main.ts.

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { APP_NAME } from "../../shared/app-name";
import { loadConfig, PATHS, REPO_ROOT } from "../../shared/config";
import { programFromConfig } from "../../shared/program";
import { startApp } from "./start";

/** Where npm run app:build puts the screens (vite.config.ts). */
const SCREENS = resolve(import.meta.dirname, "../../../dist/app");
const DEFAULT_PORT = 4310;

try {
  const { values: args } = parseArgs({
    options: {
      port: { type: "string", default: String(DEFAULT_PORT) },
      production: { type: "boolean", default: false },
    },
  });
  const port = Number(args.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error("--port must be a whole number from 1024 to 65535");
  if (!existsSync(join(SCREENS, "index.html")))
    throw new Error("The screens aren't built. Run npm run app:build first.");

  const link = await startApp({
    program: programFromConfig(loadConfig()),
    production: args.production!,
    port,
    screens: SCREENS,
    signIn: { oauthClient: PATHS.oauthClient, googleToken: PATHS.googleToken },
    appAmazonProfile: PATHS.appAmazonProfile,
    workFolder: PATHS.downloads,
    problemReports: PATHS.problemReports,
    signature: PATHS.signature,
    codeRoot: REPO_ROOT,
    log: (line) => console.error(line),
  });
  console.log(`${APP_NAME} is running${args.production ? " on the finance sheet" : " on the test copy"}. Open:`);
  console.log(link);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
