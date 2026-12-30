// The launcher's scripts (#78, 78c, plan 78 §6): launcher/install.sh and the release's launcher/launch.sh, run with
// bash against a fake releases host on 127.0.0.1 in a temporary home. Nothing reaches the internet: the host serves
// made-up releases and a made-up Node, both small tarballs this file builds. osacompile, open, osascript, sw_vers,
// uname and sysctl are stubs on PATH that write what they were asked to a calls file. The made-up Node is a shell
// script: asked to start the server, it writes run/server.json as the real server does, in the text the server's own
// writer gives (serverJsonText). Skipped on Windows.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkArchive } from "../scripts/release/check";
import { releaseJson } from "../scripts/release/notes";
import { parseUpdate, serverJsonText } from "../src/app/server/lifetime";
import { installedLaunch } from "../src/app/server/paths";
import type { UpdateStep } from "../src/shared/problem-report/update-check";
import { compileAppleScript, scriptTheLauncherRuns } from "./helpers/applescript";

const LAUNCHER = join(import.meta.dirname, "..", "launcher");
const UPDATING = "Updating ACU Int'l Books. This can take a few minutes.";

/** A made-up release on the fake host: its published release.json and its archive. */
interface HostedRelease {
  json: string;
  archive: Buffer;
}

/** The fake GitHub releases host and nodejs.org, on 127.0.0.1 only. */
class FakeHost {
  readonly releases = new Map<string, HostedRelease>();
  readonly nodes = new Map<string, { archive: Buffer; sha: string }>();
  latest: string | null = null;
  /** Drops every connection, as when the Mac is offline. */
  down = false;
  readonly requests: string[] = [];
  private server: Server | null = null;

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      const path = req.url ?? "";
      this.requests.push(path);
      if (this.down) return void req.socket.destroy();
      const body = this.answer(path);
      if (body === null) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/octet-stream" }).end(body);
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  private answer(path: string): string | Buffer | null {
    if (path === "/releases/latest/download/release.json")
      return this.latest === null ? null : (this.releases.get(this.latest)?.json ?? null);
    const archive = /^\/releases\/download\/v([0-9.]+)\/acu-intl-books-\1\.tar\.gz$/.exec(path);
    if (archive) return this.releases.get(archive[1]!)?.archive ?? null;
    const node = /^\/dist\/v([0-9.]+)\/(node-v\1-darwin-arm64\.tar\.gz|SHASUMS256\.txt)$/.exec(path);
    if (node) {
      const hosted = this.nodes.get(node[1]!);
      if (!hosted) return null;
      return node[2] === "SHASUMS256.txt" ? `${hosted.sha}  node-v${node[1]}-darwin-arm64.tar.gz\n` : hosted.archive;
    }
    return null;
  }

  /** How many times a path was asked for that holds `part`. */
  count(part: string): number {
    return this.requests.filter((r) => r.includes(part)).length;
  }
}

let tmp: string;
let home: string;
let appHome: string;
let calls: string;
let host: FakeHost;
let base: string;

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), "books-launcher-"));
  home = join(tmp, "home");
  appHome = join(home, "Library", "Application Support", "ACU Intl Books");
  calls = join(tmp, "calls.log");
  mkdirSync(home, { recursive: true });
  writeFileSync(calls, "");
  makeStubs();
  host = new FakeHost();
  base = await host.start();
});

afterEach(async () => {
  await host.stop();
  rmSync(tmp, { recursive: true, force: true });
});

/** The commands the scripts may not run for real in a test. Each writes its name and arguments to the calls file. */
function makeStubs() {
  const bin = join(tmp, "bin");
  mkdirSync(bin);
  const stub = (name: string, body = "") =>
    writeFileSync(join(bin, name), `#!/bin/bash\necho "${name} $*" >>"$BOOKS_TEST_CALLS"\n${body}`, { mode: 0o755 });
  stub("osacompile", 'mkdir -p "$2"\ncp "$3" "$2/launcher.applescript"\n');
  stub("open");
  stub("osascript");
  stub("sw_vers", "echo 99.0\n");
  stub("uname", 'case "$1" in -s) echo Darwin ;; *) echo arm64 ;; esac\n');
  stub("sysctl", "echo 1\n");
}

const STARTED_URL = "http://127.0.0.1:4310/?token=made-up";

/**
 * A made-up Node: a shell script that answers --version, and writes run/server.json when it starts the server: the
 * server's own text (serverJsonText), with the made-up server's process in `pid`.
 */
function nodeStub(version: string): string {
  const format = serverJsonText({ pid: -1, port: 4310, url: STARTED_URL }).replace("-1", "%s").replaceAll("\n", "\\n");
  return [
    "#!/bin/bash",
    'echo "node $* browsers=${PLAYWRIGHT_BROWSERS_PATH:-}" >>"$BOOKS_TEST_CALLS"',
    'case "$1" in',
    `  --version) echo v${version} ;;`,
    // A release made with `chromiumFails`: Playwright's Chromium download fails.
    '  */playwright/cli.js) if [ -f "${1%/cli.js}/fails" ]; then exit 1; fi ;;',
    "  */server/index.js)",
    `    printf '${format}' "$$" >"$3/run/server.json" ;;`,
    "esac",
    "",
  ].join("\n");
}

/** Packs `dir` as a tarball with one top folder, as the release build and nodejs.org do. */
async function pack(dir: string, top: string): Promise<Buffer> {
  const out = join(tmp, `${top}.tar.gz`);
  const result = await run("tar", ["-czf", out, "-C", dir, top], {});
  expect(result.code).toBe(0);
  return readFileSync(out);
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/**
 * Puts a made-up release on the host: this repo's launcher scripts, a server and Playwright's CLI as plain text. Its
 * Node is hosted too, unless `nodeMissing` (nodejs.org doesn't answer for it); `chromiumFails` makes its Playwright's
 * Chromium download fail.
 */
async function hostRelease(
  version: string,
  node: string,
  opts: { badChecksum?: boolean; nodeMissing?: boolean; chromiumFails?: boolean } = {},
) {
  const top = `acu-intl-books-${version}`;
  const dir = join(tmp, "build", version);
  const pkg = join(dir, top);
  mkdirSync(join(pkg, "server"), { recursive: true });
  mkdirSync(join(pkg, "node_modules", "playwright"), { recursive: true });
  cpSync(LAUNCHER, join(pkg, "launcher"), { recursive: true });
  writeFileSync(join(pkg, "server", "index.js"), "// made-up server\n");
  writeFileSync(join(pkg, "node_modules", "playwright", "cli.js"), "// made-up cli\n");
  if (opts.chromiumFails) writeFileSync(join(pkg, "node_modules", "playwright", "fails"), "");
  writeFileSync(join(pkg, "release.json"), releaseJson({ version, node, notes: [`Made-up fix in ${version}.`] }));
  writeFileSync(join(pkg, "changes.json"), `{ "v": 1, "entries": [] }\n`);
  const archive = await pack(dir, top);
  const sha = opts.badChecksum ? "0".repeat(64) : sha256(archive);
  host.releases.set(version, { json: releaseJson({ version, node, notes: [], sha256: sha }), archive });
  if (!opts.nodeMissing && !host.nodes.has(node)) await hostNode(node);
}

async function hostNode(version: string) {
  const top = `node-v${version}-darwin-arm64`;
  const dir = join(tmp, "build", `node-${version}`);
  mkdirSync(join(dir, top, "bin"), { recursive: true });
  writeFileSync(join(dir, top, "bin", "node"), nodeStub(version), { mode: 0o755 });
  const archive = await pack(dir, top);
  host.nodes.set(version, { archive, sha: sha256(archive) });
}

interface Result {
  code: number | null;
  out: string;
}

/** Runs a command without blocking the fake host, which answers in this same process. */
function run(cmd: string, args: string[], env: Record<string, string>): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (out += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out }));
  });
}

function scriptEnv(): Record<string, string> {
  return {
    HOME: home,
    PATH: `${join(tmp, "bin")}:${process.env.PATH ?? ""}`,
    BOOKS_RELEASES: `${base}/releases`,
    BOOKS_NODE_DIST: `${base}/dist`,
    BOOKS_TEST_CALLS: calls,
  };
}

const install = () => run("bash", [join(LAUNCHER, "install.sh")], scriptEnv());

/** As the launcher app does it: the current release's launch.sh, with no releases address in its environment. */
async function launch(): Promise<Result> {
  const env = scriptEnv();
  delete (env as Partial<typeof env>).BOOKS_RELEASES;
  const result = await run("bash", [join(appHome, "current", "launcher", "launch.sh")], env);
  // launch.sh writes its log, not its output; the log says what happened when a test fails.
  return { ...result, out: result.out + readIfThere(join(appHome, "logs", "launch.log")) };
}

const readIfThere = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
const link = (name: string) => readlinkSync(join(appHome, name));
const callLines = () => readFileSync(calls, "utf8").split("\n").filter(Boolean);
const clearCalls = () => writeFileSync(calls, "");
const UPDATE_JSON = () => join(appHome, "run", "update.json");
const updateJson = () => JSON.parse(readFileSync(UPDATE_JSON(), "utf8")) as unknown;
/** What the server reads of the same file. */
const updateRead = () => parseUpdate(readFileSync(UPDATE_JSON(), "utf8"));
const TIME = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/) as string;
const notInstalled = (step: UpdateStep) => ({
  unreachable: true,
  at: TIME,
  failed: { what: "install", to: "1.1.0", step },
});
const listed = (folder: string) => readdirSync(join(appHome, folder)).sort();

/** Every file under data/, with its bytes, so a test can see nothing changed. */
function snapshot(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const path = join(d, name);
      if (statSync(path).isDirectory()) walk(path);
      else files[relative(dir, path)] = readFileSync(path).toString("base64");
    }
  };
  walk(dir);
  return files;
}

/** A Google token, an Amazon profile file and a cache file, all made up. */
function plantData() {
  const data = join(appHome, "data");
  mkdirSync(join(data, "amazon"), { recursive: true });
  mkdirSync(join(data, "cache"), { recursive: true });
  writeFileSync(join(data, "google-token.json"), '{ "made": "up" }\n', { mode: 0o600 });
  writeFileSync(join(data, "amazon", "Cookies"), "made-up profile\n");
  writeFileSync(join(data, "cache", "scan-0007.json"), "{}\n");
}

/** Installs 1.0.0, pinning Node 24.0.0, and launches once. */
async function installed() {
  await hostRelease("1.0.0", "24.0.0");
  host.latest = "1.0.0";
  const result = await install();
  expect(result.code, result.out).toBe(0);
}

describe.skipIf(process.platform === "win32")("launcher scripts (#78, 78c)", { timeout: 30_000 }, () => {
  it("install: the release is current, Node and Chromium are fetched, the launcher is built, data/ is empty", async () => {
    await installed();
    expect(link("current")).toBe("releases/1.0.0");
    expect(existsSync(join(appHome, "previous"))).toBe(false);
    expect(listed("data")).toEqual([]);
    expect(readFileSync(join(appHome, "source.txt"), "utf8")).toBe(`${base}/releases\n`);
    expect(existsSync(join(appHome, "node", "v24.0.0", "bin", "node"))).toBe(true);
    expect(host.count("/dist/v24.0.0/node-v24.0.0-darwin-arm64.tar.gz")).toBe(1);
    const app = join(home, "Applications", "ACU Intl Books.app");
    expect(existsSync(app)).toBe(true);
    expect(callLines()).toEqual(
      expect.arrayContaining([
        // Before the switch: the release's own folder, not current.
        `node ${appHome}/releases/1.0.0/node_modules/playwright/cli.js install chromium browsers=${appHome}/browsers`,
        `osacompile -o ${app} ${appHome}/current/launcher/launcher.applescript`,
        `open -R ${app}`,
      ]),
    );
  });

  // A hidden browser is Playwright's headless shell, a download of its own. Without it no email can be printed and the
  // Amazon sign-in can't be checked, and a run from a checkout doesn't show it: it has the developer's shell. So the real
  // Playwright, which the release ships, says here what the launcher's own command would bring. A dry run fetches nothing.
  it("install: brings the browser of the Amazon window and the one that every hidden start opens", async () => {
    await installed();
    const asked = callLines().find((line) => line.includes("/playwright/cli.js "))!;
    const args = asked.replace(/^.*\/playwright\/cli\.js /, "").replace(/ browsers=.*$/, "");

    const cli = join(import.meta.dirname, "..", "node_modules", "playwright", "cli.js");
    const { code, out } = await run(process.execPath, [cli, ...args.split(" "), "--dry-run"], {
      PLAYWRIGHT_BROWSERS_PATH: join(tmp, "browsers"),
    });
    expect(code, out).toBe(0);
    const brought = [...out.matchAll(/\(playwright ([a-z-]+) v\d+\)/g)].map((m) => m[1]);
    expect(brought).toEqual(expect.arrayContaining(["chromium", "chromium-headless-shell"]));
    expect(existsSync(join(tmp, "browsers"))).toBe(false);
  });

  it("install: the app it builds runs a file that is there, and a letter off in its path would not be", async () => {
    await installed();
    const launcher = readFileSync(join(home, "Applications", "ACU Intl Books.app", "launcher.applescript"), "utf8");

    const script = scriptTheLauncherRuns(launcher, home);
    expect(script).toBe(join(appHome, "current", "launcher", "launch.sh"));
    expect(existsSync(script)).toBe(true);
    for (const [is, off] of [
      ["ACU Intl Books", "ACU Int'l Books"],
      ["launch.sh", "lanch.sh"],
    ] as const)
      expect(existsSync(scriptTheLauncherRuns(launcher.replaceAll(is, off), home)), off).toBe(false);
  });

  // Never without BOOKS_RELEASES: the script's own address is the real one on GitHub.
  it("install: refuses the placeholder releases address, and fetches nothing", async () => {
    const env = { ...scriptEnv(), BOOKS_RELEASES: "https://github.com/OWNER/REPO/releases" };
    const result = await run("bash", [join(LAUNCHER, "install.sh")], env);
    expect(result.code).toBe(1);
    expect(result.out).toContain("this script still has the placeholder releases address.");
    expect(host.requests).toEqual([]);
  });

  it("install again: data/ stays byte for byte the same", async () => {
    await installed();
    plantData();
    const before = snapshot(join(appHome, "data"));
    expect((await install()).code).toBe(0);
    expect(snapshot(join(appHome, "data"))).toEqual(before);
  });

  it("install again, of a release whose Node can't be fetched: stops, and current stays as it was", async () => {
    await installed();
    await hostRelease("1.1.0", "24.1.0", { nodeMissing: true });
    host.latest = "1.1.0";
    const result = await install();
    expect(result.code).toBe(1);
    expect(link("current")).toBe("releases/1.0.0");
    expect(existsSync(join(appHome, "previous"))).toBe(false);
    expect(existsSync(join(appHome, "node", "v24.0.0", "bin", "node"))).toBe(true);
  });

  it("launch with no update: starts the server, opens its page, and says there was none", async () => {
    await installed();
    clearCalls();
    const asked = host.requests.length;
    const result = await launch();
    expect(result.code, result.out).toBe(0);
    expect(updateJson()).toEqual({ v: 1, none: true, at: TIME });
    expect(host.requests.slice(asked)).toEqual(["/releases/latest/download/release.json"]);
    expect(callLines()).toEqual(
      expect.arrayContaining([
        `node ${appHome}/current/server/index.js --home ${appHome} browsers=${appHome}/browsers`,
        "open http://127.0.0.1:4310/?token=made-up",
      ]),
    );
    expect(callLines().some((l) => l.startsWith("osascript"))).toBe(false);
  });

  it("a launch that fails says to open it again, then to call support, and names a file only for support", async () => {
    await installed();
    const node = join(appHome, "node", "v24.0.0", "bin", "node");
    // The server ends before it listens.
    writeFileSync(node, '#!/bin/bash\ncase "$1" in */server/index.js) exit 1 ;; esac\n', { mode: 0o755 });
    const again = "Open it again from the Dock. If it still doesn't open, call support.\n";
    const stopped = await launch();
    expect(stopped.code).toBe(1);
    expect(stopped.out).toContain(
      `${again}For support: It stopped while starting. The details are in ${appHome}/logs/server.log\n`,
    );
    // A command of the script's own that fails: the current release can't be read.
    rmSync(join(appHome, "source.txt"));
    const broken = await launch();
    expect(broken.code).not.toBe(0);
    expect(broken.out.startsWith(`${again}For support: The details are in ${appHome}/logs/launch.log\n`)).toBe(true);
    // Once with the Mac's own bash 3.2, which runs the script for the admin. Twice with GitHub's bash 5, which seems to
    // run the ERR trap in the failing $(...) as well as in the script.
    const bash = await run("bash", ["-c", 'echo "${BASH_VERSINFO[0]}"'], scriptEnv());
    expect(["3", "5"]).toContain(bash.out.trim());
    expect(broken.out.split(again).length - 1).toBe(bash.out.trim() === "3" ? 1 : 2);
    expect(readFileSync(join(LAUNCHER, "launcher.applescript"), "utf8")).toContain("ACU Int'l Books didn't open");
  });

  // The name's apostrophe ends a quoted text in a shell. Each line that shows the name is run here, on its own way.
  describe("the app's name, with its apostrophe", () => {
    it("the notice of an update reaches macOS whole, and macOS can read it", async () => {
      await installed();
      await hostRelease("1.1.0", "24.0.0");
      host.latest = "1.1.0";
      clearCalls();
      const result = await launch();
      expect(result.code, result.out).toBe(0);

      const notice = `display notification "${UPDATING}" with title "ACU Int'l Books"`;
      expect(callLines().filter((l) => l.startsWith("osascript"))).toEqual([`osascript -e ${notice}`]);
      compileAppleScript("-e", notice);
    });

    it("macOS can read the launcher, with the name in its alert", () => {
      compileAppleScript(join(LAUNCHER, "launcher.applescript"));
    });

    it("the install ends with the name Finder shows, which has none", async () => {
      await hostRelease("1.0.0", "24.0.0");
      host.latest = "1.0.0";
      expect((await install()).out).toContain(
        "Finder now shows ACU Intl Books. Drag it to the Dock, then click it to start.\n",
      );
    });

    it("a launch with no release there says that the app isn't installed", async () => {
      await installed();
      rmSync(join(appHome, "current", "launcher", "runtime.sh"));
      const result = await launch();
      expect(result.code).toBe(1);
      expect(result.out).toContain("ACU Int'l Books isn't installed. Paste the install command again.\n");
    });
  });

  it("an update: the new release beside the old, current and previous switched, data/ the same", async () => {
    await installed();
    plantData();
    const before = snapshot(join(appHome, "data"));
    await hostRelease("1.1.0", "24.0.0");
    host.latest = "1.1.0";
    clearCalls();

    const result = await launch();
    expect(result.code, result.out).toBe(0);
    expect(listed("releases")).toEqual(["1.0.0", "1.1.0"]);
    expect([link("current"), link("previous")]).toEqual(["releases/1.1.0", "releases/1.0.0"]);
    expect(updateJson()).toEqual({ v: 1, from: "1.0.0", to: "1.1.0", at: TIME });
    expect(snapshot(join(appHome, "data"))).toEqual(before);
    // Q14: the launch says first that it is updating, once.
    expect(callLines().filter((l) => l.startsWith("osascript"))).toHaveLength(1);
    expect(callLines().find((l) => l.startsWith("osascript"))).toContain(UPDATING);
  });

  it("an older release marked Latest: back to previous, with no download", async () => {
    await installed();
    await hostRelease("1.1.0", "24.0.0");
    host.latest = "1.1.0";
    expect((await launch()).code).toBe(0);
    const downloads = host.count(".tar.gz");
    clearCalls();

    host.latest = "1.0.0";
    const result = await launch();
    expect(result.code, result.out).toBe(0);
    expect([link("current"), link("previous")]).toEqual(["releases/1.0.0", "releases/1.1.0"]);
    expect(updateJson()).toEqual({ v: 1, from: "1.1.0", to: "1.0.0", at: TIME });
    expect(host.count(".tar.gz")).toBe(downloads);
    expect(callLines().some((l) => l.startsWith("osascript"))).toBe(false);
  });

  it("a bad checksum: current stays as it was, and the app starts", async () => {
    await installed();
    await hostRelease("1.1.0", "24.0.0", { badChecksum: true });
    host.latest = "1.1.0";
    const result = await launch();
    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain("The release's checksum doesn't match. Release 1.1.0 wasn't installed.");
    expect(link("current")).toBe("releases/1.0.0");
    expect(listed("releases")).toEqual(["1.0.0"]);
    expect(updateRead()).toEqual(notInstalled("checksum"));
    expect(callLines()).toContain("open http://127.0.0.1:4310/?token=made-up");
  });

  it("an update whose Node can't be fetched: current stays as it was and starts; it updates once Node answers", async () => {
    await installed();
    // 1.1.0 pins Node 24.1.0, and nodejs.org doesn't have it right now (as when it doesn't answer).
    await hostRelease("1.1.0", "24.1.0", { nodeMissing: true });
    host.latest = "1.1.0";
    clearCalls();

    const first = await launch();
    expect(first.code, first.out).toBe(0);
    expect(link("current")).toBe("releases/1.0.0");
    expect(existsSync(join(appHome, "previous"))).toBe(false);
    expect(updateRead()).toEqual(notInstalled("node"));
    expect(callLines()).toContain(`open ${STARTED_URL}`);

    rmSync(join(appHome, "run", "server.json")); // The app was quit.
    clearCalls();
    const second = await launch();
    expect(second.code, second.out).toBe(0);
    expect(link("current")).toBe("releases/1.0.0");
    expect(callLines()).toContain(`open ${STARTED_URL}`);

    // nodejs.org answers again: the next launch updates, and says from and to.
    await hostNode("24.1.0");
    rmSync(join(appHome, "run", "server.json"));
    const third = await launch();
    expect(third.code, third.out).toBe(0);
    expect([link("current"), link("previous")]).toEqual(["releases/1.1.0", "releases/1.0.0"]);
    expect(updateJson()).toEqual({ v: 1, from: "1.0.0", to: "1.1.0", at: TIME });
  });

  it("an update whose Chromium can't be fetched: current stays as it was, and the app starts", async () => {
    await installed();
    await hostRelease("1.1.0", "24.0.0", { chromiumFails: true });
    host.latest = "1.1.0";
    clearCalls();
    const result = await launch();
    expect(result.code, result.out).toBe(0);
    expect(link("current")).toBe("releases/1.0.0");
    expect(updateRead()).toEqual(notInstalled("chromium"));
    expect(callLines()).toContain(`open ${STARTED_URL}`);
  });

  it("an answer that is no release, such as a hotel's sign-in page: a failed check, not a failed install", async () => {
    await installed();
    host.releases.set("page", { json: "<html>Sign in to the internet</html>\n", archive: Buffer.from("") });
    host.latest = "page";
    const result = await launch();
    expect(result.code, result.out).toBe(0);
    expect(link("current")).toBe("releases/1.0.0");
    expect(updateRead()).toEqual({ unreachable: true, at: TIME, failed: { what: "check", curl: 0, since: TIME } });
  });

  it("keeps when the checks began to fail from launch to launch, until one works (#701)", async () => {
    await installed();
    const next = async () => {
      rmSync(join(appHome, "run", "server.json"), { force: true }); // The app was quit.
      const result = await launch();
      expect(result.code, result.out).toBe(0);
      return updateRead();
    };
    const failing = (since: string) => ({ unreachable: true, at: TIME, failed: { what: "check", curl: 22, since } });
    const LONG_AGO = "2026-01-02T03:04:05Z";
    host.latest = null; // No release there: 404.

    // A file from before the launcher said when: the count starts now.
    writeFileSync(UPDATE_JSON(), '{ "v": 1, "unreachable": true }\n');
    const first = await next();
    expect(first).toEqual(failing(TIME));
    // The days go on from the first failure.
    writeFileSync(UPDATE_JSON(), readFileSync(UPDATE_JSON(), "utf8").replace(/("since": )"[^"]+"/, `$1"${LONG_AGO}"`));
    expect(await next()).toEqual(failing(LONG_AGO));
    expect(await next()).toEqual(failing(LONG_AGO));

    host.latest = "1.0.0";
    expect(await next()).toEqual({ none: true, at: TIME });
    host.latest = null;
    const again = await next();
    expect(again).toEqual(failing(TIME));
    expect(again).not.toEqual(failing(LONG_AGO));
  });

  it("unreachable: starts as it is, and update.json says so", async () => {
    await installed();
    host.down = true;
    const result = await launch();
    expect(result.code, result.out).toBe(0);
    expect(link("current")).toBe("releases/1.0.0");
    expect(updateRead()).toEqual({
      unreachable: true,
      at: TIME,
      failed: { what: "check", curl: expect.any(Number) as number, since: TIME },
    });
    expect(result.out).toContain("The update check couldn't reach GitHub, so 1.0.0 starts as it is.\n");
    expect(callLines()).toContain("open http://127.0.0.1:4310/?token=made-up");
  });

  it("a pin change fetches the new Node once; the same pin fetches nothing", async () => {
    await installed();
    await hostRelease("1.1.0", "24.1.0");
    host.latest = "1.1.0";
    expect((await launch()).code).toBe(0);
    expect(host.count("/dist/v24.1.0/node-v24.1.0-darwin-arm64.tar.gz")).toBe(1);
    expect(existsSync(join(appHome, "node", "v24.1.0", "bin", "node"))).toBe(true);
    const asked = host.requests.length;

    expect((await launch()).code).toBe(0);
    expect(host.requests.slice(asked)).toEqual(["/releases/latest/download/release.json"]);
  });

  it("pruning keeps current and previous, and the Node versions they pin, only", async () => {
    await installed();
    plantData();
    const before = snapshot(join(appHome, "data"));
    await hostRelease("1.1.0", "24.1.0");
    host.latest = "1.1.0";
    expect((await launch()).code).toBe(0);
    await hostRelease("1.2.0", "24.1.0");
    host.latest = "1.2.0";
    const result = await launch();
    expect(result.code, result.out).toBe(0);
    expect(listed("releases")).toEqual(["1.1.0", "1.2.0"]);
    expect(listed("node")).toEqual(["v24.1.0"]);
    expect(snapshot(join(appHome, "data"))).toEqual(before);
  });

  it("pruning leaves a run's working folder untouched, where the checkout's place for it would be gone", async () => {
    await installed();
    // The folder the installed app gives a run, as main.ts finds it.
    const release = join(appHome, "releases", "1.0.0");
    const found = installedLaunch({ home: appHome, release, exists: () => true });
    if (!found.ok) throw new Error(found.problem);
    const saved = join(found.workFolder, "302-0000000-0000001", "invoice-made-up.pdf");
    mkdirSync(join(saved, ".."), { recursive: true });
    writeFileSync(saved, "%PDF- made up\n");
    // What a release's own code works out for downloads/ (config.ts, two folders up from server/index.js).
    const beside = join(release, "server", "..", "..", "downloads");
    mkdirSync(beside);
    writeFileSync(join(beside, "invoice-made-up.pdf"), "%PDF- made up\n");
    const before = snapshot(found.workFolder);

    await hostRelease("1.1.0", "24.0.0");
    host.latest = "1.1.0";
    const result = await launch();
    expect(result.code, result.out).toBe(0);

    expect(result.out).toContain("Removing releases/downloads");
    expect(existsSync(beside)).toBe(false);
    expect(Object.keys(before)).toHaveLength(1);
    expect(snapshot(found.workFolder)).toEqual(before);
  });

  it("already running: opens its page again, with no update check and no new server", async () => {
    await installed();
    const url = `${base}/?token=made-up`;
    const port = Number(new URL(base).port);
    // The file as the running server wrote it (start.ts), not by hand, so the two can't disagree.
    writeFileSync(join(appHome, "run", "server.json"), serverJsonText({ pid: process.pid, port, url }));
    const asked = host.requests.length;
    clearCalls();

    const result = await launch();
    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain(`ACU Int'l Books is already running (pid ${process.pid}). Opening its page again.\n`);
    expect(callLines()).toEqual([`open ${url}`]);
    expect(host.requests.slice(asked)).toEqual(["/"]);
  });

  it("the server's file from a stopped launch: starts a new server", async () => {
    await installed();
    writeFileSync(
      join(appHome, "run", "server.json"),
      serverJsonText({ pid: 1, port: 1, url: "http://127.0.0.1:1/?token=old" }),
    );
    clearCalls();
    const result = await launch();
    expect(result.code, result.out).toBe(0);
    expect(callLines()).toContain("open http://127.0.0.1:4310/?token=made-up");
  });

  it("the scripts pass the release's check of our own files: no real data's shapes", () => {
    const files = readdirSync(LAUNCHER).map((name) => ({
      path: `launcher/${name}`,
      read: () => readFileSync(join(LAUNCHER, name)),
    }));
    const findings = checkArchive(files, { publish: false }).filter((f) => f.path.startsWith("launcher/"));
    expect(findings).toEqual([]);
  });
});
