// The installed app's folders and its reports, on a release laid out as the launcher does it: the server built with
// vite.server.config.ts into releases/<version>/server of a temporary home, and run with plain node. What only a bundle
// shows is checked here: where its code thinks it sits, and how its stack names a place. Synthetic values only.

import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appPaths, releaseFiles } from "../src/app/server/paths";
import { REHEARSAL_FILE, REHEARSAL_NAME, rehearsalText } from "../src/app/server/rehearsal";
import type { AppLaunch } from "../src/app/server/start";
import { launchFromDataFolder } from "../src/shared/program";
import { type CleanFrame, SERVER_FILE_SOURCE } from "../src/shared/problem-report/frames";
import { checkReport } from "../src/shared/problem-report/gate";
import { buildReport, parseRunId } from "../src/shared/problem-report/report";
import { waitsForRealWork } from "./helpers/real-work";

waitsForRealWork("The server bundled with Vite in each test, then started with plain node");

const ROOT = join(import.meta.dirname, "..");
const FIXTURES = join(import.meta.dirname, "fixtures", "installed-release");
const MAIN = join(ROOT, "src", "app", "server", "main.ts");

let tmp: string;
beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "books-installed-")));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Builds `entry` as the server of release 0.3.0, in a home whose path has a name, spaces and a percent sign in it. */
async function layOut(name: string, entry: string, alias: { find: RegExp; replacement: string }[] = []) {
  const home = join(tmp, name, "Erika Example 100%", "Library", "Application Support", "ACU Intl Books");
  const paths = appPaths(home);
  const release = releaseFiles(paths.release("0.3.0"));
  mkdirSync(release.screens, { recursive: true });
  await build({
    root: ROOT,
    configFile: join(ROOT, "vite.server.config.ts"),
    logLevel: "silent",
    resolve: { alias },
    build: { ssr: entry, outDir: join(release.dir, "server") },
  });
  writeFileSync(join(release.dir, "package.json"), '{ "type": "module" }\n');
  writeFileSync(join(release.screens, "index.html"), "<!doctype html><title>Demo screens</title>");
  writeFileSync(release.oauthClient, "{}\n");
  symlinkSync(join(ROOT, "node_modules"), join(release.dir, "node_modules"));
  return { home, paths, release, index: join(release.dir, "server", "index.js") };
}

const node = async (...args: string[]) => (await promisify(execFile)(process.execPath, args)).stdout;

/** Every text in a value, with where it is. */
function texts(value: unknown, at = ""): [string, string][] {
  if (typeof value === "string") return [[at, value]];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, v]) => texts(v, at === "" ? key : `${at}.${key}`));
}

describe("a release's own code", () => {
  it("saves a run's file in the data folder's cache, and names the function, the file and the line it broke in", async () => {
    const { home, index, paths } = await layOut("probe", join(FIXTURES, "probe.ts"));

    const printed = await node(index, home);
    const got = JSON.parse(printed) as { saved: string; server: CleanFrame[]; chunk: CleanFrame[] };

    expect(got.saved.startsWith(`${paths.data.cache}/302-0000000-0000001/invoice-`)).toBe(true);
    expect(existsSync(got.saved)).toBe(true);
    // Nothing was written beside the release, where the next update clears.
    expect(readdirSync(paths.releases)).toEqual(["0.3.0"]);

    expect(got.server[0]).toMatchObject({ fn: "thrownInTheServer", file: "server/index.js" });
    expect(got.chunk[0]).toMatchObject({
      fn: "thrownInAChunk",
      file: expect.stringMatching(/^server\/probe-chunk-[\w-]{8}\.js$/),
    });
    // The line is the one that throws, in the file the frame names.
    for (const { file, line, column } of [got.server[0]!, got.chunk[0]!]) {
      const source = readFileSync(join(paths.release("0.3.0"), file), "utf8").split("\n")[line! - 1]!;
      expect(source.slice(column! - 1)).toMatch(/^(new )?Error\("CanaryMessageText/);
    }
    expect(JSON.stringify([got.server, got.chunk])).not.toMatch(/Erika|Canary|ACU|releases|0\.3\.0/);
  });
});

describe("the installed app's entry point, bundled", () => {
  it("gives a run no path inside releases/, and the app no folder of a checkout's", async () => {
    const { home, index, paths, release } = await layOut("main", MAIN, [
      { find: /^\.\/start$/, replacement: join(FIXTURES, "start.ts") },
    ]);

    const printed = await node(index, "--home", home);
    const line = printed.split("\n").find((l) => l.startsWith("LAUNCH "))!;
    const launch = JSON.parse(line.slice("LAUNCH ".length)) as AppLaunch;

    expect(launch.workFolder).toBe(paths.data.cache);
    expect(launch.appAmazonProfile).toBe(paths.data.amazonProfile);
    expect(launch.codeRoot).toBe(release.dir);
    // What the release holds is read from it, and is the only thing named there: a new path is checked without a change here.
    const inReleases = texts(launch).filter(([, path]) => path.startsWith(paths.releases));
    expect(Object.fromEntries(inReleases)).toEqual({
      screens: release.screens,
      "signIn.oauthClient": release.oauthClient,
      codeRoot: release.dir,
      "installed.changesJson": release.changesJson,
    });
    expect(line).not.toMatch(/\.profiles|\.secrets|config\.json|downloads/);
    expect(line).not.toContain(ROOT);
  });

  it("gives the whole launch, with nothing of a rehearsal, in a release with no rehearsal.json", async () => {
    const { home, index, paths, release } = await layOut("no-rehearsal", MAIN, [
      { find: /^\.\/start$/, replacement: join(FIXTURES, "start.ts") },
    ]);

    const printed = await node(index, "--home", home);

    // Written out, so a new field or another word shows here. launchFromDataFolder(null) is the program, as it was.
    const launch = {
      program: launchFromDataFolder(null),
      production: false,
      port: 4310,
      screens: release.screens,
      signIn: { oauthClient: release.oauthClient, googleToken: paths.data.googleToken },
      appAmazonProfile: paths.data.amazonProfile,
      workFolder: paths.data.cache,
      problemReports: paths.logs.problemReports,
      signature: paths.data.signature,
      codeRoot: release.dir,
      installed: {
        serverJson: paths.run.serverJson,
        updateJson: paths.run.updateJson,
        changesJson: release.changesJson,
      },
      setup: { ports: {}, data: {} },
    };
    expect(printed).toBe(`LAUNCH ${JSON.stringify(launch)}\nACU Int'l Books is running. Open:\nnothing was started\n`);
    expect(printed).not.toContain("myDrive");
  });

  it("starts nothing in the real app's home when its release is a rehearsal, or its file can't be used", async () => {
    const { home, index, release } = await layOut("rehearsal", MAIN, [
      { find: /^\.\/start$/, replacement: join(FIXTURES, "start.ts") },
    ]);
    const file = join(release.dir, REHEARSAL_FILE);
    const started = (at: string) =>
      node(index, "--home", at).then(
        (out) => out,
        (err: { stdout: string; stderr: string }) => `refused ${err.stdout}${err.stderr}`,
      );
    const own = join(home, "..", REHEARSAL_NAME);

    writeFileSync(file, rehearsalText("Made-up demo folder"));
    expect(await started(home)).toMatch(/^refused This is a rehearsal, so it starts only in its own folder/);
    expect(await started(own)).toMatch(/^LAUNCH .*"myDriveFolderName":"Made-up demo folder"/);

    writeFileSync(file, "{}");
    expect(await started(own)).toMatch(/^refused This is a rehearsal, and its rehearsal\.json names no demo folder/);
    // There, and not a file: never taken for a release with none.
    rmSync(file);
    mkdirSync(file);
    expect(await started(own)).toMatch(/^refused EISDIR/);
    // Nor is a link to nothing.
    rmSync(file, { recursive: true });
    symlinkSync(join(release.dir, "gone"), file);
    expect(await started(own)).toMatch(/^refused ENOENT/);
    // A bundle and five starts: over the usual limit on a busy machine.
  }, 30_000);

  it("is built only of files a report can name, and the report's check takes a frame in each", async () => {
    const { release } = await layOut("chunks", MAIN);
    const files = readdirSync(join(release.dir, "server")).map((name) => `server/${name}`);

    expect(files).toContain("server/index.js");
    expect(files.length).toBeGreaterThan(1);
    for (const file of files) expect(file).toMatch(new RegExp(`^${SERVER_FILE_SOURCE}$`));
    const text = buildReport(
      {
        id: parseRunId("20261119-143200-0b7e2d")!,
        made: { now: new Date("2026-11-19T13:32:00Z"), offsetMinutes: 60 },
        version: "0.3.0",
        node: "v26.12.1",
        os: "24.1.0",
        sheet: "test copy",
        code: "step-failed",
        error: {
          class: "Error",
          status: null,
          code: null,
          frames: files.map((file) => ({ fn: "run", file, line: 12345, column: 67 })),
        },
      },
      ["Amazon"],
      { runs: [] },
    );
    expect(checkReport(text, ["Amazon"], { runs: [] })).toEqual({ ok: true });
  });
});
