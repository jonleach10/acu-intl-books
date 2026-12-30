// The installed app's own folders: every path from the app's home,
// ~/Library/Application Support/ACU Intl Books/. Pure: nothing here touches the disk.
//
// The installed app runs on a Mac only, so the paths are POSIX paths on every platform.
// `npm run app` from a checkout never uses these: it keeps PATHS (src/shared/config.ts).

import { posix } from "node:path";

const { join, isAbsolute } = posix;

/** A release's or Node's version: three numbers, so a name can never reach outside its folder. */
const VERSION = /^\d+\.\d+\.\d+$/;

export interface DataPaths {
  dir: string;
  /** The Google token, saved 0600. */
  googleToken: string;
  /** The app's Amazon profile, moved here from the checkout's .profiles/amazon-app. */
  amazonProfile: string;
  /** The signature image. */
  signature: string;
  /**
   * The per-Mac cache: the installed app's stand-in for the checkout's downloads/ folder, with the same layout
   * inside it. The scan cache's manifest and state, its set-aside copies and Amazon's downloaded invoices
   * go here. It can be rebuilt, so a new Mac starts it empty.
   */
  cache: string;
  /** `{ "v": 1, "id": "<id>" }`: the tool spreadsheet the admin picked at first run. */
  toolSpreadsheet: string;
}

export interface AppPaths {
  home: string;
  releases: string;
  /** One release's folder. */
  release(version: string): string;
  /** Links to the release that starts, and the one kept to roll back to. */
  current: string;
  previous: string;
  /** One Node version's folder: the release pins it (release/node-version). */
  node(version: string): string;
  /** Playwright's Chromium. */
  browsers: string;
  /** What the app keeps on this Mac. No update, reinstall or prune ever writes inside it. */
  data: DataPaths;
  /** The launcher's and the server's files for one launch. */
  run: { dir: string; serverJson: string; updateJson: string };
  logs: { dir: string; launchLog: string; serverLog: string; problemReports: string };
}

/** Every path of the installed app, from its home. Throws when the home isn't absolute. */
export function appPaths(home: string): AppPaths {
  if (!isAbsolute(home)) throw new Error(`The app's home must be an absolute path: ${home}`);
  const root = home.replace(/\/+$/, "");
  const at = (...parts: string[]): string => join(root, ...parts);
  const data = at("data");
  return {
    home: root,
    releases: at("releases"),
    release: (version) => at("releases", checkVersion(version)),
    current: at("current"),
    previous: at("previous"),
    node: (version) => at("node", `v${checkVersion(version)}`),
    browsers: at("browsers"),
    data: {
      dir: data,
      googleToken: join(data, "google-token.json"),
      amazonProfile: join(data, "amazon"),
      signature: join(data, "signature.png"),
      cache: join(data, "cache"),
      toolSpreadsheet: join(data, "tool-spreadsheet.json"),
    },
    run: { dir: at("run"), serverJson: at("run", "server.json"), updateJson: at("run", "update.json") },
    logs: {
      dir: at("logs"),
      launchLog: at("logs", "launch.log"),
      serverLog: at("logs", "server.log"),
      // Plan 77's problem reports: kept across updates, and not one of the data folder's five things.
      problemReports: at("logs", "problem-reports"),
    },
  };
}

export interface ReleaseFiles {
  dir: string;
  /** The built screens (npm run app:build's output). */
  screens: string;
  /** The app's Desktop OAuth client: in a published release only. */
  oauthClient: string;
  releaseJson: string;
  changesJson: string;
}

/** The files inside one release's folder. */
export function releaseFiles(dir: string): ReleaseFiles {
  return {
    dir,
    screens: join(dir, "screens"),
    oauthClient: join(dir, "oauth-client.json"),
    releaseJson: join(dir, "release.json"),
    changesJson: join(dir, "changes.json"),
  };
}

/** What the installed app's server starts with, or why it can't start. */
export type InstalledLaunch =
  | {
      ok: true;
      /** The built screens' folder. */
      screens: string;
      /** The release's OAuth client and the data folder's token, for getAuthClient. */
      signIn: { oauthClient: string; googleToken: string };
      appAmazonProfile: string;
      /** Where a run keeps its files on this Mac: the data folder's cache, which no update touches. */
      workFolder: string;
      /** Where the reports the admin sends to support are kept, beside the logs: no update touches it. */
      problemReports: string;
      /** The signature's picture in the data folder: support puts it there, and it may not be there yet. */
      signature: string;
      /** The release's folder: a problem report names the app's code from here. */
      codeRoot: string;
      /** The file that names the picked tool spreadsheet (first run writes it). */
      toolSpreadsheet: string;
    }
  | { ok: false; problem: string };

/**
 * Where the installed app finds what it starts with: the screens and the OAuth client in its release, the token, the
 * Amazon profile and the picked tool spreadsheet in the data folder. It never looks in a checkout (no config.json,
 * .secrets or .profiles), and refuses without the screens or the client. A data folder with no token or no pick yet
 * starts too: first run asks for them, and the app never signs in by itself. `exists` is the only disk access.
 */
export function installedLaunch(opts: {
  home: string;
  release: string;
  exists: (path: string) => boolean;
}): InstalledLaunch {
  const { data, logs } = appPaths(opts.home);
  const release = releaseFiles(opts.release);
  if (!opts.exists(join(release.screens, "index.html")))
    return { ok: false, problem: `This release has no screens: ${release.screens} has no index.html.` };
  if (!opts.exists(release.oauthClient))
    return { ok: false, problem: "This release has no OAuth client. A dry run's archive never has one." };
  return {
    ok: true,
    screens: release.screens,
    signIn: { oauthClient: release.oauthClient, googleToken: data.googleToken },
    appAmazonProfile: data.amazonProfile,
    workFolder: data.cache,
    problemReports: logs.problemReports,
    signature: data.signature,
    codeRoot: release.dir,
    toolSpreadsheet: data.toolSpreadsheet,
  };
}

function checkVersion(version: string): string {
  if (!VERSION.test(version)) throw new Error(`Not a version (three numbers, such as 0.3.0): ${version}`);
  return version;
}
