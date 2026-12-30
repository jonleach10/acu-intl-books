// A whole rehearsal (#506) in a temporary home: two built, offered by the local server, installed with the command it
// prints, first run, an update and a roll-back, on the demo world demo:setup makes in the Google stand-in's My Drive.
//
// Real here: the build's own steps and check, the server, the launcher's scripts, main.ts as the release's bundle in a
// process of its own, and the Google wrappers. Stand-ins: git and npm (they give this checkout's files and the bundle
// made below), nodejs.org (its Node runs this one), Chromium's download, the Mac's own commands, and Google. A made-up
// real install sits in the same home the whole time, and must come out byte for byte as it went in.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { OAuth2Client } from "google-auth-library";
import { build, type Plugin } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runDemoSetup } from "../scripts/demo-setup/run";
import { buildRelease, type BuildShell } from "../scripts/release/archive";
import { releaseJson } from "../scripts/release/notes";
import { buildRehearsal } from "../scripts/release/rehearse";
import { serveRehearsals } from "../scripts/release/serve";
import type { AboutView, SetupView, ToolSpreadsheetList } from "../src/app/api";
import { parseConfig } from "../src/shared/config";
import { programFromConfig } from "../src/shared/program";
import { realPorts } from "../src/shared/real-ports";
import { startGoogleStandIn, type GoogleStandIn } from "./google-stand-in";
import { compileAppleScript, scriptTheLauncherRuns } from "./helpers/applescript";
import { fillSettings, listSheets } from "./helpers/settings";

const ROOT = join(import.meta.dirname, "..");
const FOLDER = "Made-up demo folder";
/** What stands for the version in the bundle made once below, until a build fills in its own. */
const VERSION_HERE = "the-version-of-the-build";
const own = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }).version;
const [major, minor, patch] = own.split(".").map(Number) as [number, number, number];
const NEXT = `${major}.${minor}.${patch + 1}`;

let tmp: string;
let home: string;
let appHome: string;
let calls: string;
let standIn: GoogleStandIn;
let nodeHost: Server;
let env: NodeJS.ProcessEnv;
let releases: Server | null = null;
let releasesPort = 0;
/** The command the local server printed last. */
let pasted = "";

beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "books-rehearsal-")));
  home = join(tmp, "home");
  appHome = join(home, "Library", "Application Support", "ACU Intl Books Rehearsal");
  calls = join(tmp, "calls.log");
  mkdirSync(home);
  writeFileSync(calls, "");
  // The bundle's packages: node looks for them in each folder above the release.
  symlinkSync(join(ROOT, "node_modules"), join(tmp, "node_modules"));
  standIn = await startGoogleStandIn({ space: "my-drive", pageLimit: 50 });
  nodeHost = await hostNode();
  env = {
    ...process.env,
    HOME: home,
    PATH: `${stubs()}:${process.env.PATH}`,
    BOOKS_NODE_DIST: `http://127.0.0.1:${(nodeHost.address() as AddressInfo).port}/dist`,
    BOOKS_TEST_GOOGLE: JSON.stringify(standIn.target),
    BOOKS_TEST_CALLS: calls,
  };
  delete env.BOOKS_RELEASES;
  await bundleServer();
}, 60_000);

afterAll(async () => {
  // A test that failed half way may have left its app running.
  const running = join(appHome, "run", "server.json");
  if (existsSync(running)) process.kill((JSON.parse(readFileSync(running, "utf8")) as { pid: number }).pid);
  releases?.close();
  nodeHost.close();
  await standIn.stop();
  rmSync(tmp, { recursive: true, force: true });
});

/** main.ts as a release's server, with the fixture between it and start.ts (stand-in-start.ts). */
async function bundleServer(): Promise<void> {
  const version: Plugin = {
    name: "the-version-of-the-build",
    enforce: "pre",
    load: (id) => (id === join(ROOT, "package.json") ? JSON.stringify({ version: VERSION_HERE }) : null),
  };
  await build({
    root: ROOT,
    configFile: join(ROOT, "vite.server.config.ts"),
    logLevel: "silent",
    plugins: [version],
    resolve: {
      alias: [
        { find: /^\.\/start$/, replacement: join(import.meta.dirname, "fixtures/installed-release/stand-in-start.ts") },
      ],
    },
    build: { ssr: join(ROOT, "src/app/server/main.ts"), outDir: join(tmp, "bundle") },
  });
}

/** git and npm for the build: this checkout's files, the bundle, and a Playwright that downloads nothing. */
const shell: BuildShell = {
  read: () => `${"a1".repeat(20)}\n`,
  run(command, args, cwd, extra) {
    if (command === "tar") {
      execFileSync("tar", args, { cwd, stdio: "ignore", env: { ...process.env, ...extra } });
    } else if (command === "git") {
      const files = ["package.json", "package-lock.json", "CHANGES.md", "release", ".nvmrc", "launcher"];
      execFileSync("tar", ["-cf", args[args.indexOf("-o") + 1]!, "-C", ROOT, ...files], { stdio: "ignore" });
    } else if (command === "npx") {
      mkdirSync(join(cwd, "dist/app"), { recursive: true });
      writeFileSync(join(cwd, "dist/app/index.html"), "<!doctype html><title>Demo screens</title>");
    } else if (args.includes("app:build-server")) {
      const { version } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as { version: string };
      cpSync(join(tmp, "bundle"), join(cwd, "dist/server"), { recursive: true });
      for (const name of readdirSync(join(cwd, "dist/server"))) {
        const path = join(cwd, "dist/server", name);
        writeFileSync(path, readFileSync(path, "utf8").replaceAll(VERSION_HERE, version));
      }
    } else if (args.includes("--omit=dev")) {
      const dir = join(cwd, "node_modules/playwright");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), '{"name":"playwright","type":"module","exports":"./index.js"}\n');
      writeFileSync(join(dir, "index.js"), "export const chromium = {};\n");
      writeFileSync(join(dir, "cli.js"), "// downloads nothing\n");
    }
  },
};

/** The Mac's commands the scripts call, as tests/launcher-scripts.test.ts stands in for them. */
function stubs(): string {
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
  return bin;
}

/** A place with a real release in it, as the releases repo's: the one after this checkout's, under a release's names. */
const REAL_RELEASES = (): string => `http://127.0.0.1:${(nodeHost.address() as AddressInfo).port}/releases`;

/**
 * nodejs.org, holding the Node this checkout pins: a script that runs this test's own Node. The same server is the place
 * with a real release (REAL_RELEASES).
 */
async function hostNode(): Promise<Server> {
  const version = readFileSync(join(ROOT, "release/node-version"), "utf8").trim();
  const top = `node-v${version}-darwin-arm64`;
  mkdirSync(join(tmp, "node", top, "bin"), { recursive: true });
  writeFileSync(
    join(tmp, "node", top, "bin/node"),
    `#!/bin/bash\ncase "$1" in --version) echo v${version} ;; */playwright/cli.js) ;; *) exec "${process.execPath}" "$@" ;; esac\n`,
    { mode: 0o755 },
  );
  execFileSync("tar", ["-czf", join(tmp, "node.tar.gz"), "-C", join(tmp, "node"), top]);
  const archive = readFileSync(join(tmp, "node.tar.gz"));
  const sha256 = createHash("sha256").update(archive).digest("hex");
  const files: Record<string, Buffer | string> = {
    [`/dist/v${version}/${top}.tar.gz`]: archive,
    [`/dist/v${version}/SHASUMS256.txt`]: `${sha256}  ${top}.tar.gz\n`,
    "/releases/latest/download/release.json": releaseJson({ version: NEXT, node: version, notes: [], sha256 }),
    [`/releases/download/v${NEXT}/acu-intl-books-${NEXT}.tar.gz`]: archive,
  };
  const server = createServer((req, res) => {
    const file = files[req.url ?? ""];
    res.writeHead(file === undefined ? 404 : 200).end(file);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

/** Offers the built rehearsals with this one as the latest, at the same port each time, as support does. */
async function offer(latest: string): Promise<void> {
  if (releases) {
    releases.closeAllConnections();
    await new Promise((done) => releases!.close(done));
  }
  const lines: string[] = [];
  const from = join(tmp, "rehearsals");
  releases = await serveRehearsals({ from, latest, port: releasesPort, log: (line) => void lines.push(line) });
  releasesPort = (releases.address() as AddressInfo).port;
  pasted = lines.find((line) => line.startsWith("curl "))!;
}

/** Runs a script as Terminal or the launcher does, without blocking the servers in this process. */
function bash(...args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("/bin/bash", args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (out += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out }));
  });
}

/** Opens the app as its launcher does, and follows the link it opens the browser on. */
async function launch() {
  writeFileSync(calls, "");
  const result = await bash(join(appHome, "current/launcher/launch.sh"));
  const log = ["launch.log", "server.log"].map((name) => join(appHome, "logs", name));
  const logs = () => log.map((path) => (existsSync(path) ? readFileSync(path, "utf8") : "")).join("\n");
  expect(result.code, result.out + logs()).toBe(0);
  const link = /^open (http:\S+)$/m.exec(readFileSync(calls, "utf8"))![1]!;
  const { origin } = new URL(link);
  const cookie = (await fetch(link, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0]!;
  const get = async <T>(path: string): Promise<T> => {
    const answer = await fetch(`${origin}${path}`, { headers: { cookie } });
    expect(answer.status, `${path}\n${logs()}`).toBe(200);
    return (await answer.json()) as T;
  };
  const post = (path: string, body: unknown = {}) =>
    fetch(`${origin}${path}`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const quit = async () => {
    expect((await post("/api/quit")).status).toBe(202);
    await expect.poll(() => existsSync(join(appHome, "run/server.json"))).toBe(false);
  };
  return { get, post, quit, logs };
}

/** Every file and link under a folder, with what it holds. */
function snapshot(dir: string): Record<string, string> {
  const held: Record<string, string> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink()) held[path] = `-> ${readlinkSync(path)}`;
    else if (entry.isFile()) held[path] = readFileSync(path).toString("base64");
    else held[path] = "folder";
  }
  return held;
}

/** The program's own app in the same home: a release, a sign-in, a pick and a run's files, all made up. */
function plantRealInstall(): () => Record<string, string> {
  const real = join(home, "Library/Application Support/ACU Intl Books");
  const app = join(home, "Applications/ACU Intl Books.app");
  const files = {
    [join(real, `releases/${own}/release.json`)]: "{}",
    [join(real, "source.txt")]: "https://github.com/made-up/releases\n",
    [join(real, "data/google-token.json")]: '{"made":"up"}',
    [join(real, "data/tool-spreadsheet.json")]: '{"v":1,"id":"demo-real-tool"}',
    [join(real, "data/cache/scan.json")]: "{}",
    [join(real, "run/update.json")]: "{}",
    [join(real, "logs/launch.log")]: "made up\n",
    [join(app, "launcher.applescript")]: "made up",
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  symlinkSync(`releases/${own}`, join(real, "current"));
  return () => ({ ...snapshot(real), ...snapshot(app) });
}

/** The demo world, as npm run demo:setup makes it in the test account's My Drive. Gives its tool spreadsheet's ID. */
async function demoWorld(): Promise<string> {
  standIn.drive.addPath([FOLDER]);
  const program = programFromConfig(
    parseConfig({
      spreadsheetId: "demo-not-production",
      myDriveFolderName: FOLDER,
      testDriveFolder: "Check",
      yearFolderTemplate: "{year} Demo Finances",
      monthFolderTemplate: "({n}) {month} {year} Receipts",
      vendorName: "Some vendor",
      reportsDir: "/nowhere/reports",
    }),
  );
  const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
  auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });
  const ports = realPorts(program, async () => auth, { google: standIn.target });
  const made = await runDemoSetup(
    {
      drive: await ports.openDrive(),
      openSheets: (id) => ports.openSheets({ id, isProduction: false, label: "a demo sheet" }),
      writeFile: async (path, bytes) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, bytes);
      },
      log: () => {},
    },
    { production: false, dryRun: false, seed: 1, program, localDir: join(tmp, "demo-files") },
  );
  // Production's own tool spreadsheet, as if this account could open it too.
  standIn.drive.placeSpreadsheet(
    standIn.drive.addPath(["Real tool"]),
    "demo-real-tool",
    "Real tool – settings and state",
  );
  const real = { "Test folder": "", "Shared drive": "Demo drive" };
  const sheets = { sheet: (id: string) => standIn.spreadsheets.sheet(id) };
  await fillSettings(sheets, "demo-real-tool", program, real);
  await listSheets(sheets, "demo-real-tool", [2026, "demo-real-sheet"]);
  return made.toolSpreadsheet.id!;
}

describe.skipIf(process.platform === "win32")(
  "a rehearsal, from its build to its roll-back",
  { timeout: 120_000 },
  () => {
    it("installs, goes through first run, updates and rolls back, and leaves its data and the real app alone", async () => {
      const demoTool = await demoWorld();
      const realInstall = plantRealInstall();
      const realBefore = realInstall();
      const client = join(tmp, "test-account.json");
      writeFileSync(
        client,
        JSON.stringify({
          installed: { client_id: "made-up.apps.googleusercontent.com", client_secret: "made-up-secret" },
        }),
      );
      for (const as of [null, NEXT])
        await buildRehearsal(
          { client, myDriveFolderName: FOLDER, as, lists: false, out: join(tmp, "rehearsals") },
          {
            root: ROOT,
            log: () => {},
            lists: async () => ({ index: null, problems: [], warnings: [] }),
            readText: async (path) => readFileSync(path, "utf8"),
            commandLineClient: async () => null,
            build: (opts) => buildRelease(opts, shell),
          },
        );

      // Install, with the printed command alone: nothing set in front of it and nothing in the environment.
      await offer(own);
      const installed = await bash("-c", pasted);
      expect(installed.code, installed.out).toBe(0);
      expect(readlinkSync(join(appHome, "current"))).toBe(`releases/${own}`);
      expect(readdirSync(join(appHome, "data"))).toEqual([]);
      const launcher = join(home, "Applications/ACU Intl Books Rehearsal.app/launcher.applescript");
      expect(readFileSync(launcher, "utf8")).toContain('& "ACU Intl Books Rehearsal"');
      expect(readFileSync(launcher, "utf8")).toContain(`display alert "ACU Int'l Books Rehearsal didn't open"`);
      compileAppleScript(launcher);
      const runs = scriptTheLauncherRuns(readFileSync(launcher, "utf8"), home);
      expect(runs).toBe(join(appHome, "current/launcher/launch.sh"));
      expect(existsSync(runs)).toBe(true);
      expect(installed.out).toContain("Finder now shows ACU Intl Books Rehearsal.");

      // First run: sign in, production's tool spreadsheet refused, the demo world's picked, Amazon left for later.
      const first = await launch();
      expect(first.logs()).toContain("as a rehearsal, on the demo world");
      expect(await first.get<SetupView>("/api/setup")).toMatchObject({ step: "google", state: "signed-out" });
      expect((await first.post("/api/setup/google")).status).toBe(202);
      await expect.poll(async () => (await first.get<SetupView>("/api/setup")).step).toBe("pick");
      const { choices } = await first.get<ToolSpreadsheetList>("/api/setup/tool-spreadsheets");
      expect(choices.map((c) => c.id).sort()).toEqual(["demo-real-tool", demoTool].sort());
      const refused = await first.post("/api/setup/tool-spreadsheet", { id: "demo-real-tool" });
      expect([refused.status, ((await refused.json()) as { error: string }).error]).toEqual([
        422,
        expect.stringMatching(/^This is a rehearsal, and that is production's/),
      ]);
      expect((await first.post("/api/setup/tool-spreadsheet", { id: demoTool })).status).toBe(200);
      expect((await first.post("/api/setup/amazon", { signIn: false })).status).toBe(200);
      expect(await first.get<SetupView>("/api/setup")).toEqual({ step: "ready" });

      /** The demo world's months, through its Settings and its folder: the app works, not only starts. */
      const months = (app: Awaited<ReturnType<typeof launch>>) =>
        app.get<{ sheet: string; months: { bankLines: number }[] }>("/api/months");
      const seen = await months(first);
      expect(seen.sheet).toBe("test copy");
      expect(seen.months.reduce((n, m) => n + m.bankLines, 0)).toBeGreaterThan(0);
      expect(await first.get<AboutView>("/api/about")).toMatchObject({ version: own });
      await first.quit();

      // A run's file, so the data folder holds each kind of thing an update must leave.
      mkdirSync(join(appHome, "data/cache"), { recursive: true });
      writeFileSync(join(appHome, "data/cache/scan-0007.json"), "{}\n");
      const data = snapshot(join(appHome, "data"));
      expect(Object.keys(data)).toHaveLength(4);

      // The update: offered as the latest, taken at the next launch, with nothing asked again.
      await offer(NEXT);
      const updated = await launch();
      const notice =
        `display notification "Updating ACU Int'l Books Rehearsal. This can take a few minutes." ` +
        `with title "ACU Int'l Books Rehearsal"`;
      expect(readFileSync(calls, "utf8")).toContain(`osascript -e ${notice}\n`);
      compileAppleScript("-e", notice);
      const about = await updated.get<AboutView>("/api/about");
      expect(about).toMatchObject({ version: NEXT });
      expect(JSON.stringify(about)).toContain(`A made-up change, to rehearse the update to ${NEXT}.`);
      expect(await updated.get<SetupView>("/api/setup")).toEqual({ step: "ready" });
      expect(await months(updated)).toEqual(seen);
      await updated.quit();
      expect([readlinkSync(join(appHome, "current")), readlinkSync(join(appHome, "previous"))]).toEqual([
        `releases/${NEXT}`,
        `releases/${own}`,
      ]);
      expect(snapshot(join(appHome, "data"))).toEqual(data);

      // The roll-back: the older one offered as the latest again.
      await offer(own);
      const back = await launch();
      expect(await back.get<AboutView>("/api/about")).toMatchObject({ version: own });
      expect(await back.get<SetupView>("/api/setup")).toEqual({ step: "ready" });
      expect(await months(back)).toEqual(seen);
      await back.quit();
      expect(readlinkSync(join(appHome, "current"))).toBe(`releases/${own}`);
      expect(snapshot(join(appHome, "data"))).toEqual(data);

      // The real app beside it: not a byte, a link or a folder of it changed.
      expect(realInstall()).toEqual(realBefore);
      expect(readdirSync(join(home, "Applications")).sort()).toEqual([
        "ACU Intl Books Rehearsal.app",
        "ACU Intl Books.app",
      ]);
      // Production's sheets: only the tool spreadsheet was read, to know whose it is.
      expect(standIn.requests.filter((r) => r.path.includes("demo-real-sheet"))).toEqual([]);
      expect(standIn.requests.filter((r) => r.path.includes("demo-real-tool") && r.method !== "GET")).toEqual([]);
      expect(standIn.refused).toEqual([]);

      // Each pointed at the other's place. The real app's script takes no rehearsal, though it has that version already.
      env.BOOKS_RELEASES = `http://127.0.0.1:${releasesPort}/releases`;
      const real = await bash(join(ROOT, "launcher/install.sh"));
      expect([real.code, real.out]).toEqual([1, expect.stringContaining("couldn't download release.json")]);
      expect(realInstall()).toEqual(realBefore);

      // A rehearsal takes no release that is really published, at an install or as an update.
      const rehearsal = snapshot(appHome);
      env.BOOKS_RELEASES = REAL_RELEASES();
      const wrong = await bash(join(appHome, "current/launcher/install.sh"));
      delete env.BOOKS_RELEASES;
      expect([wrong.code, wrong.out]).toEqual([1, expect.stringContaining("couldn't download release.json")]);
      expect(snapshot(appHome)).toEqual(rehearsal);
      writeFileSync(join(appHome, "source.txt"), `${REAL_RELEASES()}\n`);
      const stayed = await launch();
      expect(JSON.parse(readFileSync(join(appHome, "run/update.json"), "utf8"))).toMatchObject({
        v: 1,
        unreachable: true,
        failed: "check",
      });
      expect(await stayed.get<AboutView>("/api/about")).toMatchObject({ version: own });
      await stayed.quit();
      expect(readlinkSync(join(appHome, "current"))).toBe(`releases/${own}`);
    });
  },
);
