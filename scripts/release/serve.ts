// npm run release -- --serve: offers the built rehearsals on this Mac only (#506), at the addresses a rehearsal's
// install.sh and launch.sh ask for, as GitHub's releases page would, and prints the command to paste.
//
// It listens on 127.0.0.1, so no other machine reaches it. A page in this Mac's browser could ask it too, so it answers
// only a request made to its own address, and none with a header a browser sends: only the scripts' curl has business
// here. It looks an address up in a list made at the start, with the bytes it gives, and never turns one into a path, so
// nothing outside the list can be asked for, nor a file changed since. The list holds only whole rehearsals: a dry run's
// archive, a release's, a link or a half-written build isn't one.

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { compareVersions, VERSION } from "./notes";
import { archiveName, REHEARSAL_LATEST, RELEASES_LINE } from "./rehearsal";

/** An installed rehearsal keeps this address for its updates, so it is the same each time. */
export const SERVE_PORT = 4320;
const LOOPBACK = "127.0.0.1";

export interface ServeRequest {
  /** The folder the rehearsals were built into. */
  from: string;
  /** The version to offer as the latest; the newest when null. */
  latest: string | null;
  port: number;
  log: (line: string) => void;
}

/** A rehearsal's files as they were when they were checked. */
interface Offered {
  version: string;
  archive: Buffer;
  releaseJson: Buffer;
  /** install.sh, with no address filled in yet. */
  installScript: string;
}

/**
 * install.sh asking this server, as a published one asks GitHub: support then pastes a command of the same form as the
 * admin's, with nothing set in front of it.
 */
export function installScriptFor(text: string, releases: string): string {
  if (text.split("\n").filter((line) => RELEASES_LINE.test(line)).length !== 1)
    throw new Error("A rehearsal's install.sh doesn't say where releases come from in the way this server fills in.");
  return text.replace(RELEASES_LINE, (_line, before: string, after: string) => `${before}${releases}${after}`);
}

/** Listens until it is closed. Throws, with nothing listening, when there is no such rehearsal or the port is taken. */
export async function serveRehearsals({ from, latest, port, log }: ServeRequest): Promise<Server> {
  const offered = builtRehearsals(from, log);
  if (offered.length === 0)
    throw new Error("There is no rehearsal to offer. Build one first: npm run release -- --rehearsal.");
  const chosen = latest === null ? offered[0]! : offered.find((r) => r.version === latest);
  if (chosen === undefined)
    throw new Error(`There is no rehearsal ${latest}. Built: ${offered.map((r) => r.version).join(", ")}.`);
  // Before listening, so a script it can't fill in is told here and not by the paste.
  for (const { installScript } of offered) installScriptFor(installScript, "");

  const answers = new Map<string, Buffer>();
  const server = createServer((req, res) => answer(req, res, answers));
  await listen(server, port);
  const host = `${LOOPBACK}:${(server.address() as AddressInfo).port}`;
  const releases = `http://${host}/releases`;
  answers.set(`/releases${REHEARSAL_LATEST}`, chosen.releaseJson);
  answers.set("/releases/latest/download/install.sh", Buffer.from(installScriptFor(chosen.installScript, releases)));
  for (const { version, archive } of offered)
    answers.set(`/releases/download/v${version}/${archiveName(version, true)}`, archive);

  log(
    `Offering ${offered.length === 1 ? "1 rehearsal" : `${offered.length} rehearsals`} on this Mac only, at ${host}:`,
  );
  for (const { version } of offered) log(`  ${version}${version === chosen.version ? " (latest)" : ""}`);
  log("");
  log("To install it, paste this in Terminal:");
  log("");
  log(`curl -fsSL ${releases}/latest/download/install.sh | /bin/bash`);
  log("");
  log("To offer another version, press Ctrl-C and start this again with --latest <version>.");
  return server;
}

/** The whole rehearsals in the folder, newest first. Anything named for a version that isn't one is told, and left out. */
function builtRehearsals(from: string, log: (line: string) => void): Offered[] {
  let names: string[];
  try {
    names = readdirSync(from);
  } catch {
    return [];
  }
  const offered: Offered[] = [];
  for (const version of names.filter((name) => VERSION.test(name))) {
    const dir = join(from, version);
    const read = (name: string): Buffer => {
      if (!lstatSync(join(dir, name)).isFile()) throw new Error("not a file");
      return readFileSync(join(dir, name));
    };
    try {
      if (!lstatSync(dir).isDirectory()) throw new Error("not a folder");
      const archive = read(archiveName(version, true));
      const releaseJson = read("release.json");
      const said = JSON.parse(releaseJson.toString("utf8")) as { version?: unknown; sha256?: unknown };
      const sha256 = createHash("sha256").update(archive).digest("hex");
      if (said.version !== version || said.sha256 !== sha256) throw new Error("not what release.json says");
      offered.push({ version, archive, releaseJson, installScript: read("install.sh").toString("utf8") });
    } catch {
      log(`${version} isn't a whole rehearsal, so it isn't offered. Build it again.`);
    }
  }
  return offered.sort((a, b) => compareVersions(b.version, a.version));
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", (err: NodeJS.ErrnoException) =>
      reject(
        err.code === "EADDRINUSE"
          ? new Error(
              `Port ${port} is in use. Stop what uses it, or give another with --port. An installed rehearsal looks ` +
                "for updates at the port it was installed from, so after a change of port, paste the command again.",
            )
          : err,
      ),
    );
    server.listen(port, LOOPBACK, resolve);
  });
}

/** A current browser sends one or more with any request a page makes; curl sends none of them. */
const BROWSERS = ["origin", "referer", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest"];

function answer(req: IncomingMessage, res: ServerResponse, answers: ReadonlyMap<string, Buffer>): void {
  const refuse = (status: number, why: string): void => {
    res.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(`${why}\n`);
  };
  const { port } = req.socket.address() as AddressInfo;
  if (req.headers.host !== `${LOOPBACK}:${port}` || BROWSERS.some((name) => req.headers[name] !== undefined))
    return refuse(403, "This server answers only a rehearsal's own scripts on this Mac.");
  if (req.method !== "GET" && req.method !== "HEAD") return refuse(405, "This server only gives files.");
  const found = answers.get(req.url ?? "");
  if (found === undefined) return refuse(404, "There is no such file.");
  res.writeHead(200, {
    "content-type": "application/octet-stream",
    "content-length": found.length,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
  });
  res.end(req.method === "HEAD" ? undefined : found);
}
