// The app's lifetime (#78, 78c, plan 78 §4.3): Quit, the idle stop and "what was fixed". The pure parts on made-up
// values, and Seam 1: the app's HTTP API in-process on the fake ports with a fake clock and a fake timer. Nothing
// stops a process here: `exit` is a spy. Synthetic data only.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AboutView } from "../src/app/api";
import { createApp, type AppOptions } from "../src/app/server/app";
import { memoryAssets } from "../src/app/server/assets";
import {
  AppLifetime,
  IDLE_CHECK_MS,
  IDLE_STOP_MS,
  type LifetimeOptions,
  notesSince,
  parseChanges,
  parseUpdate,
  QUIT_WHILE_RUNNING,
  shouldStop,
} from "../src/app/server/lifetime";
import { WEB_MANIFEST } from "../src/app/server/routes/pwa";
import { RUN_KINDS, type RunKinds } from "../src/app/server/runs";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { headerRow } from "../src/sandbox/fakes/sheets";
import { parseConfig } from "../src/shared/config";
import { type Program, programFromConfig } from "../src/shared/program";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { VERSION } from "../src/shared/version";
import { fillSettings } from "./helpers/settings";

const MINUTE = 60_000;
const T0 = Date.parse("2026-11-02T09:00:00.000Z");

const CHANGES = [
  { version: "0.4.0", notes: ["Months read faster.", "Quit waits for a run to end."] },
  { version: "0.3.0", notes: ["The run panel names the step it is on."] },
  { version: "0.2.0", notes: ["The months screen shows the year so far."] },
  { version: "0.1.0", notes: ["The first release of the app."] },
];

describe("shouldStop (the idle stop, Q19 (a))", () => {
  const at = (minutes: number, busy = { runActive: false, amazonWindowOpen: false }) =>
    shouldStop({ lastRequestAt: T0, now: T0 + minutes * MINUTE, ...busy });

  it("stops after 30 minutes with no request, not at 29", () => {
    expect(at(29)).toBe(false);
    expect(at(29.99)).toBe(false);
    expect(at(30)).toBe(true);
    expect(IDLE_STOP_MS).toBe(30 * MINUTE);
  });

  it("never stops while a run is going or the Amazon window is open", () => {
    expect(at(90, { runActive: true, amazonWindowOpen: false })).toBe(false);
    expect(at(90, { runActive: false, amazonWindowOpen: true })).toBe(false);
  });
});

describe("parseUpdate and parseChanges (launch.sh's update.json, the release's changes.json)", () => {
  it("reads each shape launch.sh writes", () => {
    expect(parseUpdate('{ "v": 1, "from": "0.2.0", "to": "0.4.0" }')).toEqual({ from: "0.2.0", to: "0.4.0" });
    expect(parseUpdate('{"v":1,"unreachable":true}')).toEqual({ unreachable: true });
    expect(parseUpdate('{"v":1,"none":true}')).toEqual({ none: true });
  });

  const AT = "2026-12-26T08:00:00Z";
  const SINCE = "2026-12-12T08:00:00Z";
  const failed = (facts: object) => JSON.stringify({ v: 1, unreachable: true, at: AT, ...facts });

  it("reads when the check was and what failed (#701)", () => {
    expect(parseUpdate(`{"v":1,"none":true,"at":"${AT}"}`)).toEqual({ none: true, at: AT });
    expect(parseUpdate(`{"v":1,"from":"0.2.0","to":"0.4.0","at":"${AT}"}`)).toEqual({
      from: "0.2.0",
      to: "0.4.0",
      at: AT,
    });
    expect(parseUpdate(failed({ failed: "check", curl: 28, since: SINCE }))).toEqual({
      unreachable: true,
      at: AT,
      failed: { what: "check", curl: 28, since: SINCE },
    });
    expect(parseUpdate(failed({ failed: "install", to: "0.5.0", step: "node" }))).toEqual({
      unreachable: true,
      at: AT,
      failed: { what: "install", to: "0.5.0", step: "node" },
    });
  });

  it.each([
    { failed: "check", curl: 28, since: "last week" },
    { failed: "check", curl: 28 },
    { failed: "install", to: "0.5.0", step: "toString" },
    { failed: "install", to: "<html>", step: "node" },
    { failed: "something new" },
  ])("keeps only that the check failed from %j", (facts) => {
    expect(parseUpdate(failed(facts))).toEqual({ unreachable: true, at: AT });
  });

  it("treats a missing, broken or unknown file as nothing to say", () => {
    for (const text of [null, "", "not json", "[]", '{"from":"0.2.0"}', '{"from":"x","to":"0.4.0"}', '{"v":2}'])
      expect([text, parseUpdate(text)]).toEqual([text, null]);
  });

  it("reads changes.json's entries, and nothing from a missing or broken file", () => {
    expect(parseChanges(JSON.stringify({ v: 1, entries: CHANGES }))).toEqual(CHANGES);
    expect(parseChanges(null)).toEqual([]);
    expect(parseChanges("{")).toEqual([]);
    expect(parseChanges('{"v":1,"entries":[{"version":"0.1.0","notes":"not a list"}]}')).toEqual([]);
  });

  it("gives the notes after `from` up to `to`, newest first; none going back", () => {
    expect(notesSince(CHANGES, "0.2.0", "0.4.0").map((e) => e.version)).toEqual(["0.4.0", "0.3.0"]);
    expect(notesSince(CHANGES, "0.3.0", "0.4.0").map((e) => e.version)).toEqual(["0.4.0"]);
    expect(notesSince(CHANGES, "0.4.0", "0.3.0")).toEqual([]);
  });
});

/** An AppLifetime on a fake clock and a fake timer, with what it is busy with set by the test. */
function lifetime(opts: Partial<LifetimeOptions> = {}) {
  let now = T0;
  const busy = { runActive: false, amazonWindowOpen: false };
  const ticks: (() => void)[] = [];
  const exit = vi.fn();
  const closeAmazon = vi.fn(async () => {});
  const life = new AppLifetime(
    {
      now: () => now,
      exit,
      update: null,
      changes: [],
      every: (ms, fn) => {
        expect(ms).toBe(IDLE_CHECK_MS);
        ticks.push(fn);
      },
      ...opts,
    },
    { busy: () => ({ ...busy }), closeAmazon },
  );
  /** Moves the clock to `minutes` after T0 and lets the timer check, as it does every minute. */
  const at = (minutes: number) => {
    now = T0 + minutes * MINUTE;
    for (const tick of ticks) tick();
  };
  return { life, busy, exit, closeAmazon, at, ticks };
}

describe("AppLifetime: the idle stop on its timer", () => {
  it("stops once at 30 minutes with no request, and not at 29", () => {
    const { exit, at } = lifetime();
    at(29);
    expect(exit).not.toHaveBeenCalled();
    at(30);
    at(31);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith("idle");
  });

  it("starts counting again at each request", () => {
    const { life, exit, at } = lifetime();
    at(20);
    life.touch();
    at(49);
    expect(exit).not.toHaveBeenCalled();
    at(50);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("waits for a run going at 30 minutes, then 30 minutes from its end", () => {
    const { busy, exit, at } = lifetime();
    busy.runActive = true;
    at(30);
    at(45);
    busy.runActive = false; // The run ended between the checks at 45 and 46.
    at(46);
    at(74);
    expect(exit).not.toHaveBeenCalled();
    at(75);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("never stops while the Amazon window is open", () => {
    const { busy, exit, at } = lifetime();
    busy.amazonWindowOpen = true;
    at(30);
    at(240);
    expect(exit).not.toHaveBeenCalled();
  });

  it("has no timer when it is given none (the sandbox and most tests)", () => {
    const life = new AppLifetime(
      { now: () => T0, exit: vi.fn(), update: null, changes: [] },
      { busy: () => ({ runActive: false, amazonWindowOpen: false }), closeAmazon: async () => {} },
    );
    expect(life.about(VERSION).update).toBeNull();
  });
});

describe("AppLifetime: Quit", () => {
  it("refuses while a run is going, and stops nothing", () => {
    const { life, busy, exit } = lifetime();
    busy.runActive = true;
    expect(life.quit()).toEqual({ status: 409, error: QUIT_WHILE_RUNNING });
    expect(exit).not.toHaveBeenCalled();
  });

  it("closes the Amazon window, then exits once, however often it is asked", async () => {
    const { life, busy, exit, closeAmazon } = lifetime();
    busy.amazonWindowOpen = true;
    expect(life.quit()).toEqual({ status: 202 });
    expect(life.quit()).toEqual({ status: 202 });
    await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(1));
    expect(exit).toHaveBeenCalledWith("quit");
    expect(closeAmazon).toHaveBeenCalledTimes(1);
  });

  it("still exits when closing the Amazon window fails", async () => {
    const { life, exit, closeAmazon } = lifetime();
    closeAmazon.mockRejectedValueOnce(new Error("the window was gone"));
    life.quit();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith("quit"));
  });

  it("doesn't stop for idleness after Quit has begun", async () => {
    const { life, exit, at } = lifetime();
    life.quit();
    at(30);
    await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(1));
    expect(exit).toHaveBeenCalledWith("quit");
  });
});

describe("AppLifetime: about", () => {
  const changes = CHANGES;

  it("says nothing with no update record (npm run app) or when nothing changed", () => {
    expect(lifetime().life.about("0.4.0")).toEqual({ version: "0.4.0", update: null, unreachable: false });
    expect(lifetime({ update: { none: true }, changes }).life.about("0.4.0")).toEqual({
      version: "0.4.0",
      update: null,
      unreachable: false,
    });
  });

  it("gives the notes since the version it updated from", () => {
    const { life } = lifetime({ update: { from: "0.2.0", to: "0.4.0" }, changes });
    expect(life.about("0.4.0")).toEqual({
      version: "0.4.0",
      update: { from: "0.2.0", to: "0.4.0", direction: "up", notes: changes.slice(0, 2) },
      unreachable: false,
    });
  });

  it("says when it went back to an older release, with no notes", () => {
    const { life } = lifetime({ update: { from: "0.4.0", to: "0.3.0" }, changes });
    expect(life.about("0.3.0").update).toEqual({ from: "0.4.0", to: "0.3.0", direction: "back", notes: [] });
  });

  it("says when the update check couldn't reach GitHub", () => {
    const { life } = lifetime({ update: { unreachable: true }, changes });
    expect(life.about("0.4.0")).toEqual({ version: "0.4.0", update: null, unreachable: true });
  });

  it("gives Settings what failed: the days from the first failed check to this one, also after Dismiss (#701)", () => {
    const check = (at: string) =>
      lifetime({
        update: { unreachable: true, at, failed: { what: "check", curl: 6, since: "2026-12-12T12:00:00Z" } },
      }).life;
    expect(check("2026-12-12T12:00:00Z").about("0.4.0").failed).toEqual({
      what: "check",
      since: "12.12.2026",
      days: 0,
    });
    expect(check("2026-12-26T11:59:59Z").about("0.4.0").failed).toMatchObject({ days: 13 });
    const long = check("2026-12-26T12:00:00Z");
    long.dismiss();
    expect(long.about("0.4.0")).toMatchObject({ unreachable: false, failed: { days: 14 } });
    const install = lifetime({
      update: { unreachable: true, failed: { what: "install", to: "0.5.0", step: "node" } },
    }).life;
    expect(install.about("0.4.0").failed).toEqual({ what: "install", to: "0.5.0" });
  });

  it("ignores a record for another version than the one running", () => {
    const { life } = lifetime({ update: { from: "0.2.0", to: "0.3.0" }, changes });
    expect(life.about("0.4.0").update).toBeNull();
  });

  it("says it once per launch: after Dismiss, nothing", () => {
    const { life } = lifetime({ update: { from: "0.2.0", to: "0.4.0" }, changes });
    life.dismiss();
    expect(life.about("0.4.0")).toEqual({ version: "0.4.0", update: null, unreachable: false });
    const unreachable = lifetime({ update: { unreachable: true } }).life;
    unreachable.dismiss();
    expect(unreachable.about("0.4.0").unreachable).toBe(false);
  });
});

// Seam 1: the routes, through createApp on the fake ports.

const PORT = 4321;
const TOKEN = "made-at-launch-for-this-test";
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const TOOL = "demo-tool-test";

const PROGRAM: Program = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: "demo-test-copy",
    testToolSpreadsheetId: TOOL,
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: "/demo/reports",
  }),
);

/** A kind of run whose one step waits until the test lets it go. */
function heldKind(): { kinds: RunKinds; release: () => void } {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const kinds: RunKinds = {
    ...RUN_KINDS,
    "mark-no-receipt": {
      ...RUN_KINDS["mark-no-receipt"],
      steps: async () => [{ name: "Waiting", run: () => held }],
    },
  };
  return { kinds, release };
}

function build(opts: Partial<AppOptions> = {}) {
  const fakes = fakePorts(PROGRAM, { now: new Date(T0) });
  void fakes.sheet(TOOL).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  const toolFolder = fakes.drive.addPath(["2026 Demo Finances", "Demo test", "Demo tool (test copy)"]);
  fakes.drive.placeSpreadsheet(toolFolder, TOOL, "Demo tool (test copy) – settings and state");
  void fillSettings(fakes, TOOL, PROGRAM);
  let now = T0;
  const ticks: (() => void)[] = [];
  const exit = vi.fn();
  const app = createApp({
    token: TOKEN,
    workFolder: "/demo/downloads",
    port: PORT,
    person: { name: "the admin" },
    program: PROGRAM,
    ports: () => fakes,
    production: false,
    screens: memoryAssets({ "index.html": "<div id=root></div>" }),
    log: () => {},
    thisMac: { host: "Admin-Mac#aaaabbbb", pid: 4242, processAlive: () => false },
    lifetime: {
      now: () => now,
      exit,
      // An older version than the one running: 0.0.0 is older than any release.
      update: { from: "0.0.0", to: VERSION },
      changes: [{ version: VERSION, notes: ["A made-up note for this test."] }],
      every: (_ms, fn) => void ticks.push(fn),
    },
    ...opts,
  });
  const at = (minutes: number) => {
    now = T0 + minutes * MINUTE;
    for (const tick of ticks) tick();
  };
  return { app, exit, at };
}

type App = ReturnType<typeof createApp>;

const get = (app: App, path: string) =>
  Promise.resolve(app.request(path, { headers: { host: HOST, cookie: `books-token=${TOKEN}` } }));

const post = (app: App, path: string, headers: Record<string, string> = {}, body: unknown = {}) =>
  Promise.resolve(
    app.request(path, {
      method: "POST",
      headers: {
        host: HOST,
        cookie: `books-token=${TOKEN}`,
        origin: ORIGIN,
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );

describe("POST /api/quit", () => {
  it("answers 202 and calls exit once", async () => {
    const { app, exit } = build();
    expect((await post(app, "/api/quit")).status).toBe(202);
    await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(1));
    expect(exit).toHaveBeenCalledWith("quit");
  });

  it("answers 409 with the words while a run is going, and quits once it has ended", async () => {
    const { kinds, release } = heldKind();
    const { app, exit } = build({ runKinds: kinds });
    expect((await post(app, "/api/runs", {}, { kind: "mark-no-receipt" })).status).toBe(202);
    const refused = await post(app, "/api/quit");
    expect(refused.status).toBe(409);
    // Not "stop it": an import and a finish have no Stop, and ask for the Mac to be left open.
    expect(await refused.json()).toEqual({ error: "A run is going. Wait for it to finish, then quit." });
    expect(exit).not.toHaveBeenCalled();
    release();
    await vi.waitFor(async () =>
      expect(((await (await get(app, "/api/runs/current")).json()) as { state: string }).state).toBe("done"),
    );
    expect((await post(app, "/api/quit")).status).toBe(202);
    await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(1));
  });

  it("answers 409 while a run is starting: the lock is taken and its steps aren't made yet", async () => {
    // The kind's steps are made only when the test lets go, as when Google is slow to open the finance sheet.
    let letGo = () => {};
    const held = new Promise<void>((resolve) => (letGo = resolve));
    let stepsAsked = false;
    const kinds: RunKinds = {
      ...RUN_KINDS,
      "mark-no-receipt": {
        ...RUN_KINDS["mark-no-receipt"],
        steps: async () => {
          stepsAsked = true;
          await held;
          return [{ name: "A made-up step", run: async () => {} }];
        },
      },
    };
    const thisMac = { host: "Admin-Mac#aaaabbbb", pid: 4242, processAlive: (pid: number) => pid === 4242 };
    const { app, exit } = build({ runKinds: kinds, thisMac });
    const starting = post(app, "/api/runs", {}, { kind: "mark-no-receipt" });
    await vi.waitFor(() => expect(stepsAsked).toBe(true));
    expect(((await (await get(app, "/api/lock")).json()) as { state: string }).state).toBe("held");

    const quit = await post(app, "/api/quit");
    const quitBody = quit.status === 409 ? await quit.json() : null;
    letGo();
    expect((await starting).status).toBe(202);
    expect(quit.status).toBe(409);
    expect(quitBody).toEqual({ error: QUIT_WHILE_RUNNING });
    await new Promise((r) => setTimeout(r, 20));
    expect(exit).not.toHaveBeenCalled();
  });

  it("answers 409 while a Start is on its way, before the lock: nothing ends a start", async () => {
    const life = lifetime();
    let finish = () => {};
    const started = life.life.whileStarting(() => new Promise<void>((resolve) => (finish = resolve)));
    expect(life.life.quit()).toEqual({ status: 409, error: QUIT_WHILE_RUNNING });
    // The idle stop waits for it too.
    life.at(45);
    expect(life.exit).not.toHaveBeenCalled();
    finish();
    await started;
    expect(life.life.quit()).toEqual({ status: 202 });
    await vi.waitFor(() => expect(life.exit).toHaveBeenCalledWith("quit"));
  });

  it("is told of a click's change, not of a run, while only that is on its way; a run going is told first", async () => {
    const life = lifetime();
    let finish = () => {};
    const saving = life.life.whileSaving(() => new Promise<void>((resolve) => (finish = resolve)));
    expect(life.life.quit()).toEqual({ status: 409, error: "A change is being saved. Try again in a moment." });
    life.busy.runActive = true;
    expect(life.life.quit()).toEqual({ status: 409, error: QUIT_WHILE_RUNNING });
    life.busy.runActive = false;
    // The idle stop waits for it too.
    life.at(45);
    expect(life.exit).not.toHaveBeenCalled();
    finish();
    await saving;
    expect(life.life.quit()).toEqual({ status: 202 });
  });

  it("is refused without an Origin, from another page, or without the token", async () => {
    const { app, exit } = build();
    const noOrigin = await app.request("/api/quit", {
      method: "POST",
      headers: { host: HOST, cookie: `books-token=${TOKEN}` },
    });
    expect(noOrigin.status).toBe(403);
    expect((await post(app, "/api/quit", { origin: "http://elsewhere.example" })).status).toBe(403);
    expect((await post(app, "/api/quit", { cookie: "books-token=wrong" })).status).toBe(401);
    expect(
      (await app.request("/api/quit", { method: "GET", headers: { host: HOST, cookie: `books-token=${TOKEN}` } }))
        .status,
    ).toBe(404);
    await new Promise((r) => setTimeout(r, 10));
    expect(exit).not.toHaveBeenCalled();
  });
});

describe("the idle stop through the app", () => {
  it("counts the screens' requests: each one starts the 30 minutes again", async () => {
    const { app, exit, at } = build();
    at(25);
    await get(app, "/api/about");
    at(54);
    expect(exit).not.toHaveBeenCalled();
    at(55);
    expect(exit).toHaveBeenCalledWith("idle");
  });

  it("doesn't count a request the access checks refuse", async () => {
    const { app, exit, at } = build();
    at(25);
    await app.request("/api/about", { headers: { host: HOST, cookie: "books-token=wrong" } });
    at(30);
    expect(exit).toHaveBeenCalledWith("idle");
  });
});

describe("the PWA layer: the web manifest and its icons", () => {
  const WEB = join(import.meta.dirname, "../src/app/web");

  it("serves the manifest with its type, for this launch's browser only", async () => {
    const { app } = build();
    const res = await get(app, "/manifest.webmanifest");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/manifest+json");
    expect(await res.json()).toMatchObject({
      name: "ACU Int'l Books",
      start_url: "/",
      scope: "/",
      display: "standalone",
    });
    const noCookie = await app.request("/manifest.webmanifest", { headers: { host: HOST } });
    expect(noCookie.status).toBe(401);
  });

  it("names icons the screens ship, a 192 and a 512 PNG among them", () => {
    const icons = WEB_MANIFEST.icons.map((i) => i.src);
    for (const src of icons) expect([src, existsSync(join(WEB, "public", src))]).toEqual([src, true]);
    expect(WEB_MANIFEST.icons.filter((i) => i.type === "image/png").map((i) => i.sizes)).toEqual([
      "192x192",
      "512x512",
    ]);
  });

  it("is linked from the screens with the cookie, beside the icons", () => {
    const html = readFileSync(join(WEB, "index.html"), "utf8");
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />');
    for (const href of ["/icon.svg", "/apple-touch-icon.png"]) {
      expect(html).toContain(`href="${href}"`);
      expect(existsSync(join(WEB, "public", href))).toBe(true);
    }
  });
});

describe("GET /api/about and POST /api/about/dismiss", () => {
  it("gives the version, and what this launch's update fixed, until Dismiss", async () => {
    const { app } = build();
    const about = (await (await get(app, "/api/about")).json()) as AboutView;
    expect(about).toEqual({
      version: VERSION,
      update: {
        from: "0.0.0",
        to: VERSION,
        direction: "up",
        notes: [{ version: VERSION, notes: ["A made-up note for this test."] }],
      },
      unreachable: false,
    });
    expect((await post(app, "/api/about/dismiss")).status).toBe(204);
    expect(((await (await get(app, "/api/about")).json()) as AboutView).update).toBeNull();
  });

  it("answers even when the tool spreadsheet's Settings can't be read", async () => {
    const { app } = build({ ports: () => fakePorts(PROGRAM, { now: new Date(T0) }) });
    expect((await get(app, "/api/about")).status).toBe(200);
  });

  it("says nothing of an update when the app is given no lifetime (most tests)", async () => {
    const { app } = build({ lifetime: undefined });
    expect(await (await get(app, "/api/about")).json()).toEqual({ version: VERSION, update: null, unreachable: false });
  });
});
