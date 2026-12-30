// npm run release -- --rehearsal: builds a rehearsal from HEAD (#506), for support to install on this Mac from the
// local server (serve.ts). It publishes nothing: its ports hold no git, no gh and no network. docs/install.md has the
// steps. The disk, the real-data lists and the build are ports.

import { basename } from "node:path";
import type { BuildOptions, BuiltRelease } from "./archive";
import { VERSION } from "./notes";
import { appClient } from "./oauth-client";
import { type PublishPorts, usableLists } from "./publish";

export interface RehearsalRequest {
  /** The file Google Cloud gave for the test account's own Desktop client. */
  client: string;
  /** The demo world's folder, at the top of the test account's My Drive. */
  myDriveFolderName: string;
  /** Another version to build it as, or null for the commit's own. */
  as: string | null;
  /** Whether to check it against the real-data lists, as a published release is. */
  lists: boolean;
  /** The folder rehearsals are kept in, each in a folder named for its version. */
  out: string;
}

export interface RehearsalPorts extends Pick<PublishPorts, "root" | "commandLineClient" | "lists" | "log"> {
  /** A file's text, or null when it can't be read. */
  readText(path: string): Promise<string | null>;
  build(opts: BuildOptions): BuiltRelease;
}

/** The app's own client, in support's secrets folder (publish-ports.ts, APP_CLIENT_FILE). */
const PROGRAMS_CLIENT = "app-oauth-client.json";

export async function buildRehearsal(request: RehearsalRequest, ports: RehearsalPorts): Promise<void> {
  const { as, myDriveFolderName } = request;
  if (myDriveFolderName.trim() === "") throw new Error("--my-drive needs the demo folder's name.");
  if (as !== null && !VERSION.test(as)) throw new Error("--as needs a version of three numbers, such as 0.3.1.");
  if (as !== null && as.split(".").some((n) => n !== String(Number(n))))
    throw new Error("--as needs a version whose numbers don't start with a zero, such as 0.3.1.");
  // By its name, unread: it refuses the test account, and a rehearsal has no use for it.
  if (basename(request.client).toLowerCase() === PROGRAMS_CLIENT)
    throw new Error("That is the program's own client. A rehearsal takes the test account's.");
  const text = await ports.readText(request.client);
  if (text === null) throw new Error("The client's file can't be read.");
  const client = appClient(text);
  if (client === null) throw new Error("The client's file isn't a Desktop client's, as Google gives it.");

  // By what it holds, since its file's name is also the one a checkout of the test account's gives its client.
  const programs = appClient((await ports.commandLineClient()) ?? "");
  if (programs?.id === client.id)
    throw new Error("That is the program's own client, the command line's. A rehearsal takes the test account's.");

  // From here on the client is in hand, so everything shown goes through its hide, as when publishing.
  const log = (line: string): void => ports.log(client.hide(line));
  if (programs === null)
    log("The program's command-line client can't be read, so this client wasn't compared with it.");
  try {
    const lists = request.lists ? await usableLists({ lists: () => ports.lists(), log }) : null;
    const built = ports.build({
      root: ports.root,
      commit: "HEAD",
      out: request.out,
      log,
      rehearsal: { oauthClient: client.text, myDriveFolderName, as, lists },
    });
    log("");
    log(`Rehearsal ${built.version}, Node ${built.node}`);
    log(`  ${built.archive}`);
    log(`  ${built.files} files, ${(built.bytes / 1024 / 1024).toFixed(1)} MB, sha256 ${built.sha256}`);
    log(`Checks passed, ${lists === null ? "without" : "with"} the real-data lists. Nothing was published.`);
    log("Offer it on this Mac: npm run release -- --serve");
  } catch (err) {
    // No cause: the error as it came could still show the client.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(client.hide(err instanceof Error ? err.message : String(err)));
  }
}
