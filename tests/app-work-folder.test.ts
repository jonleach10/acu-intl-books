// The app's working folder, from its two entry points to a run: main.ts's launch (installedLaunch) and index.ts's, through
// the real startApp, to the real ports' options and the RunDeps a run gets. The release is laid out in a temporary home.
// The real ports are made up here, so nothing reaches Google or Amazon. Synthetic values only.

import type { ServerType } from "@hono/node-server";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appContext, type AppOptions } from "../src/app/server/app";
import { appPaths, installedLaunch, releaseFiles } from "../src/app/server/paths";
import { type AppLaunch, startApp } from "../src/app/server/start";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { PATHS, REPO_ROOT } from "../src/shared/config";
import type { Program } from "../src/shared/program";
import type { RealPortOptions } from "../src/shared/real-ports";
import { TEST_PROGRAM } from "./helpers/program";

const seen = vi.hoisted(() => ({
  apps: [] as unknown[],
  ports: [] as unknown[],
  launches: [] as unknown[],
  servers: [] as unknown[],
  /** index.ts is under test: startApp only says what it was given. */
  onlyLaunch: false,
  /** What config.json holds; set below, since the mock of config.ts must not load what loads config.ts. */
  config: null as unknown,
}));

vi.mock("../src/shared/real-ports", () => ({
  realPorts: (program: never, _signIn: unknown, opts: unknown) => {
    seen.ports.push(opts);
    return fakePorts(program);
  },
}));
vi.mock("../src/app/server/app", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/app/server/app")>();
  return {
    ...actual,
    createApp: (opts: AppOptions) => {
      seen.apps.push(opts);
      return actual.createApp(opts);
    },
  };
});
vi.mock("../src/app/server/serve", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/app/server/serve")>();
  return {
    ...actual,
    listenOnLoopback: async (...args: Parameters<typeof actual.listenOnLoopback>) => {
      const server = await actual.listenOnLoopback(...args);
      seen.servers.push(server);
      return server;
    },
  };
});
vi.mock("../src/app/server/start", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/app/server/start")>();
  return {
    ...actual,
    startApp: async (launch: AppLaunch) => {
      seen.launches.push(launch);
      return seen.onlyLaunch ? "nothing was started" : actual.startApp(launch);
    },
  };
});
vi.mock("../src/shared/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/shared/config")>();
  return { ...actual, loadConfig: () => seen.config };
});
// index.ts looks for the built screens, which a lane may not have.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const screens = (path: unknown) => seen.onlyLaunch && String(path).endsWith("dist/app/index.html");
  return { ...actual, existsSync: (path: string) => screens(path) || actual.existsSync(path) };
});

const PROGRAM: Program = { ...TEST_PROGRAM, testToolSpreadsheetId: "demo-tool-test" };
seen.config = PROGRAM;

let home: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "app-work-folder-")));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  for (const server of seen.servers as ServerType[]) server.close();
  for (const list of [seen.apps, seen.ports, seen.launches, seen.servers]) list.length = 0;
  seen.onlyLaunch = false;
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

/** Every text in a value, functions left out. */
function texts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(texts);
}

/** Starts the app and gives what the app and the real ports were made with, and what a run gets. */
async function started(launch: Omit<AppLaunch, "program" | "production" | "port" | "log">) {
  await startApp({ program: PROGRAM, production: false, port: 0, log: () => {}, ...launch });
  const opts = seen.apps[0] as AppOptions;
  const deps = appContext(opts).runDeps(PROGRAM);
  return { opts, deps, ports: seen.ports[0] as RealPortOptions };
}

describe("the installed app", () => {
  function release() {
    const paths = appPaths(home);
    const files = releaseFiles(paths.release("0.3.0"));
    mkdirSync(files.screens, { recursive: true });
    writeFileSync(join(files.screens, "index.html"), "<!doctype html><title>Demo screens</title>");
    writeFileSync(files.oauthClient, "{}\n");
    const launch = installedLaunch({ home, release: files.dir, exists: existsSync });
    if (!launch.ok) throw new Error(launch.problem);
    return { paths, files, launch };
  }

  it("gives a run, and its Amazon, no path inside releases/", async () => {
    const { paths, files, launch } = release();

    const { opts, deps, ports } = await started(launch);

    expect(deps.workFolder).toBe(paths.data.cache);
    expect(ports).toMatchObject({ appAmazonProfile: paths.data.amazonProfile, downloads: paths.data.cache });
    // Whatever else a run is given later is looked through too: the deps' own texts, and what their openers answer.
    const given = texts([deps, deps.targets(), await deps.claimant()]);
    expect(given).toContain(paths.data.cache);
    for (const path of given) expect(path).not.toContain(paths.releases);
    // The real ports read the OAuth client in the release, and nothing else there.
    expect(texts(ports).filter((path) => path.startsWith(paths.releases))).toEqual([files.oauthClient]);
    expect(opts.codeRoot).toBe(files.dir);
  });

  it("signs with the picture in the data folder, as it is when it is asked for, and has none before support puts it there", async () => {
    const { paths, launch } = release();
    const { opts } = await started(launch);
    expect(await opts.signature!()).toBeNull();
    mkdirSync(paths.data.dir, { recursive: true });
    writeFileSync(join(paths.data.dir, "signature.png"), "a made-up picture");
    expect(Buffer.from((await opts.signature!())!).toString()).toBe("a made-up picture");
  });

  it("starts without making either folder: a run's file and the first report sent do that", async () => {
    const { paths, launch } = release();
    await started(launch);
    expect(existsSync(paths.data.cache)).toBe(false);
    expect(existsSync(paths.logs.problemReports)).toBe(false);
  });
});

describe("npm run app", () => {
  it("gives a run the checkout's downloads/, the app's own Amazon profile, and reports this checkout's code", async () => {
    seen.onlyLaunch = true;
    const savedArgv = process.argv;
    process.argv = [savedArgv[0]!, "app"];
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errors: unknown[] = [];
    vi.spyOn(console, "error").mockImplementation((m: unknown) => void errors.push(m));
    try {
      await import("../src/app/server/index");
    } finally {
      process.argv = savedArgv;
    }
    expect(errors).toEqual([]);
    const launch = seen.launches[0] as AppLaunch;
    expect(launch).toMatchObject({
      workFolder: join(REPO_ROOT, "downloads"),
      problemReports: join(REPO_ROOT, "problem-reports"),
      signature: join(REPO_ROOT, ".secrets/signature.png"),
      appAmazonProfile: join(REPO_ROOT, ".profiles/amazon-app"),
      codeRoot: REPO_ROOT,
    });

    seen.onlyLaunch = false;
    const { screens, signIn, appAmazonProfile, workFolder, problemReports, codeRoot } = launch;
    // Not the checkout's own picture: no test may open it.
    const signature = join(home, "signature.png");
    const own = { screens, signIn, appAmazonProfile, workFolder, problemReports, signature, codeRoot };
    const { deps, ports } = await started(own);
    expect(deps.workFolder).toBe(PATHS.downloads);
    expect(ports).toMatchObject({ appAmazonProfile: PATHS.appAmazonProfile, downloads: PATHS.downloads });
    expect(texts(ports)).not.toContain(PATHS.amazonProfile);
  });
});
