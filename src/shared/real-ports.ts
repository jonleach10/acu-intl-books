// The real port factory: a program's ports on Google, Amazon in Playwright, the real merge and print, and
// the system clock. Only entry points import it; the structural guard keeps the sandbox off it, since it
// loads googleapis. It signs in to Google once, on the first Google port a run opens, so a run that stops
// before then never reads the token. Playwright loads only when Amazon or print is used.

import type { OAuth2Client } from "google-auth-library";
import type { AmazonSessionPort } from "./amazon/session";
import { realClock } from "./clock";
import { PATHS } from "./config";
import type { Ports } from "./ports";
import type { Program } from "./program";
import type { ClaudeSessionPort } from "./reading/claude-status";
import { getAuthClient } from "./google/auth";
import { googleClients, type GoogleTarget } from "./google/clients";
import { SharedDrive, signedInAs } from "./google/drive";
import { Gmail } from "./google/gmail";
import { Sheets } from "./google/sheets";
import { mergePdfs } from "../tools/receipts-inbox/merge";

export interface RealPortOptions {
  /**
   * The app's Amazon profile folder: the app's entry point gives it, for its session and for a run's Amazon. Without it
   * the app's session has none, and a run's Amazon opens support's, PATHS's, as the command line does.
   */
  appAmazonProfile?: string;
  /** Where a run's Amazon saves the documents it downloads: the app gives its working folder. Default PATHS's. */
  downloads?: string;
  /** The OAuth client the default sign-in reads: the installed app's is in its release. Default PATHS's. */
  oauthClient?: string;
  /** The token the default sign-in reads: the installed app's is in its data folder. Default PATHS's. */
  googleToken?: string;
  /**
   * Where the Google ports send their requests and the default sign-in its refresh: a test's Google stand-in
   * (clients.ts). Google itself when absent; no entry point sets it.
   */
  google?: GoogleTarget;
}

/** The program's real ports. `signIn` gives the Google client; by default the stored token's, which never prompts. */
export function realPorts(program: Program, signIn?: () => Promise<OAuth2Client>, opts: RealPortOptions = {}): Ports {
  const paths = {
    oauthClient: opts.oauthClient ?? PATHS.oauthClient,
    googleToken: opts.googleToken ?? PATHS.googleToken,
  };
  const google = opts.google;
  const signInWith = signIn ?? (() => getAuthClient(paths, google));
  let auth: Promise<OAuth2Client> | null = null;
  const client = (): Promise<OAuth2Client> => (auth ??= signInWith());
  return {
    openSheets: async (target) => {
      const signedIn = await client();
      return new Sheets(signedIn, target.id, googleClients(signedIn, google).sheets);
    },
    // The one place the Drive's mode is picked: My Drive mode only when config names a My Drive folder.
    openDrive: async () =>
      program.myDriveFolderName === undefined
        ? SharedDrive.open(await client(), program.sharedDriveName, google)
        : SharedDrive.openMyDriveFolder(await client(), program.myDriveFolderName, google),
    openGmail: async () => new Gmail(await client(), google),
    openAmazon: async () =>
      (await import("../tools/amazon-receipts/amazon-port")).createAmazonPort({
        profileDir: opts.appAmazonProfile ?? PATHS.amazonProfile,
        downloads: opts.downloads ?? PATHS.downloads,
      }),
    amazonSession: appAmazonSession(opts.appAmazonProfile),
    claudeSession: noClaudeYet,
    mergePdfs,
    printHtml: async (html) => (await import("../tools/receipts-inbox/print")).printHtml(html),
    now: () => realClock.now(),
    clock: realClock,
    whoAmI: async () => signedInAs(await client(), google),
  };
}

/**
 * Stands in for Claude Code's sign-in check: it looks at nothing and starts nothing. The ticket that lets Claude read
 * receipts replaces it with the check in a module still to be written, reading/claude-cli.ts, the only one that may
 * start Claude Code. That is a one-way door, so nothing else may.
 */
const noClaudeYet: ClaudeSessionPort = { check: async () => ({ state: "not-installed" }) };

/** The app's Amazon profile, loading Playwright on first use. The CLI gives no folder: its tools never use this. */
function appAmazonSession(profileDir: string | undefined): AmazonSessionPort {
  let live: Promise<AmazonSessionPort> | null = null;
  const session = (): Promise<AmazonSessionPort> => {
    if (profileDir === undefined) throw new Error("These ports have no app Amazon profile");
    return (live ??= import("./amazon/live-window").then((m) => m.liveAmazonSession({ profileDir })));
  };
  return {
    quietCheck: async () => (await session()).quietCheck(),
    open: async () => (await session()).open(),
  };
}
