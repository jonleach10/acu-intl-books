// A wrong turn at first run, put right from the app: another Google account, a permission left out, and another tool
// spreadsheet. Through the app's addresses, in-process on the fakes. Made-up accounts, tokens and spreadsheets only.

import { describe, expect, it } from "vitest";
import type { ReportPreview, SetupView, SettingsView, ToolSpreadsheetList } from "../src/app/api";
import { KEEP_TOOL } from "../src/app/server/change-tool";
import { type FoundSpreadsheet, SETUP_TEXT, TOOL_SPREADSHEET_SUFFIX } from "../src/app/server/setup";
import { googleDown } from "../src/sandbox/fakes/google-down";
import type { FakePorts } from "../src/sandbox/fakes/ports";
import { FakeSetup, type FakeSetupOptions } from "../src/sandbox/fakes/setup";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { AuthError, SharedDriveNotSeenError } from "../src/shared/google-errors";
import { launchFromDataFolder } from "../src/shared/program";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { SETTINGS_TAB } from "../src/shared/settings";
import { LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { loggedImports } from "../src/tools/import-bank-statement/recover-plan";
import {
  buildApp,
  type Built,
  demoFakes,
  events,
  FINANCE,
  get,
  lockRecord,
  plantSupportRun,
  post,
  PROGRAM,
  readLog,
  TOOL,
} from "./helpers/app-context";
import { ALL, csv, form, record, SEPTEMBER, withCookie, world } from "./helpers/bank-import";
import { fillSettings } from "./helpers/settings";

const OTHER_TOOL = "demo-other-tool-spreadsheet";
const found = (id: string, folder: string): FoundSpreadsheet => ({
  id,
  name: `${folder}${TOOL_SPREADSHEET_SUFFIX}`,
  folder,
});
const FOUND = [found(TOOL, "Demo tool (test copy)"), found(OTHER_TOOL, "Other tool (test copy)")];
const WRONG = { account: "Private person (private@example.com)", found: [] };
const RIGHT = { account: "Demo admin (admin@example.org)", found: FOUND };

/** So that its sign-in isn't offered after a pick. */
const NO_AMAZON = { "Amazon store": "" };

interface Mac extends Built {
  setup: FakeSetup;
}

/** The installed app on a Mac, on the fakes: two tool spreadsheets are ready to be used. */
async function mac(opts: FakeSetupOptions = {}, on = demoFakes()): Promise<Mac> {
  const { fakes } = on;
  const setup = new FakeSetup({ found: FOUND, ...opts });
  fakes.whoAmI = async () => setup.account;
  await addOtherTool(on);
  const app = { program: launchFromDataFolder(null), setup: { ports: setup, data: setup } };
  return { ...buildApp({ on, ...app }), setup };
}

async function addOtherTool({ fakes, toolFolder }: { fakes: FakePorts; toolFolder: string }): Promise<void> {
  fakes.drive.placeSpreadsheet(toolFolder, OTHER_TOOL, `Other tool (test copy)${TOOL_SPREADSHEET_SUFFIX}`);
  await fakes.sheet(OTHER_TOOL).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  await fillSettings(fakes, OTHER_TOOL, PROGRAM, NO_AMAZON);
  const { grid } = fakes.sheet(TOOL).tab(SETTINGS_TAB);
  grid.find((r) => r[0]!.text === "Amazon store")![1] = cell(NO_AMAZON["Amazon store"]);
}

const json = async <T>(res: Promise<Response>): Promise<T> => (await (await res).json()) as T;
const view = ({ app }: Mac) => json<SetupView>(get(app, "/api/setup"));
const press = ({ app }: Mac, path: string, body: unknown = {}) =>
  json<SetupView>(post(app, `/api/setup/${path}`, body));
const listed = async ({ app }: Mac) =>
  (await json<ToolSpreadsheetList>(get(app, "/api/setup/tool-spreadsheets"))).choices.map((c) => c.id);
const token = ({ setup }: Mac) => setup.files.get("google-token.json");

/**
 * Asks for the ports of a program the app has settled on, beside the launch's, and says how often they were made by then.
 * Each time they are, they sign in anew.
 */
function portsMade(on: Mac): () => number {
  let times = 0;
  on.ctx.opts.ports = (program) => {
    if (program === PROGRAM) times++;
    return { ...on.fakes };
  };
  return () => {
    on.ctx.portsFor(PROGRAM);
    return times;
  };
}

/** Sign In to Google, and once through Google's page. */
async function signIn(on: Mac): Promise<SetupView> {
  await press(on, "google");
  on.setup.finishSignIn();
  await expect.poll(async () => JSON.stringify(await view(on))).not.toContain("signing-in");
  return view(on);
}

describe("signed in with an account that can't see the spreadsheet", () => {
  it("the pick names the account, another one is used, and the months show", async () => {
    const on = await mac({ next: [{ as: WRONG }, { as: RIGHT }] });
    expect(await signIn(on)).toEqual({ step: "pick", account: "private@example.com" });
    expect(await listed(on)).toEqual([]);

    expect(await press(on, "google/another")).toEqual({ step: "google", state: "switching", failed: false });
    expect(await signIn(on)).toEqual({ step: "pick", account: "admin@example.org" });
    expect(await listed(on)).toContain(TOOL);
    expect(await press(on, "tool-spreadsheet", { id: TOOL })).toEqual({ step: "ready" });
    expect((await get(on.app, "/api/months")).status).toBe(200);
  });

  it("asks every program's ports to sign in again, so nothing goes on as the old account", async () => {
    const on = await mac({ next: [{ as: WRONG }, { as: RIGHT }] });
    const made = portsMade(on);
    expect([made(), made()]).toEqual([1, 1]);
    await signIn(on);
    expect(made()).toBe(2);
  });

  it("the old sign-in stays until the new one is complete: after a failure, Cancel, and a relaunch", async () => {
    const on = await mac({ next: [{ as: WRONG }, { permissionMissing: true }] });
    await signIn(on);
    const old = token(on);

    await press(on, "google/another");
    expect(await signIn(on)).toEqual({ step: "google", state: "switching", failed: "permission" });
    expect(token(on)).toBe(old);
    await press(on, "google");
    on.setup.failSignIn("Timed out waiting for the Google sign-in.");
    await expect.poll(() => view(on)).toEqual({ step: "google", state: "switching", failed: "unfinished" });

    // The app is closed here and opened again, or the admin clicks Cancel: the old account still works.
    const { app } = buildApp({
      on: { fakes: on.fakes, toolFolder: on.toolFolder },
      program: launchFromDataFolder(null),
      setup: { ports: on.setup, data: on.setup },
    });
    const kept = { step: "pick", account: "private@example.com" };
    expect(await json(get(app, "/api/setup"))).toEqual(kept);
    expect(await press(on, "google/cancel")).toEqual(kept);
    expect(token(on)).toBe(old);
  });

  it("a sign-in finished on Google's page after both Cancels changes nothing", async () => {
    const on = await mac({ next: [{ as: WRONG }, { as: RIGHT }] });
    await signIn(on);
    const old = token(on);
    await press(on, "google/another");
    await press(on, "google");
    await press(on, "google/cancel");
    await press(on, "google/cancel");
    on.setup.finishSignIn();
    expect(await view(on)).toEqual({ step: "pick", account: "private@example.com" });
    expect(token(on)).toBe(old);
  });

  it("still offers the pick when Google doesn't say who is signed in", async () => {
    const on = await mac({ token: true });
    on.fakes.whoAmI = () => Promise.reject(googleDown(TOOL));
    expect(await view(on)).toEqual({ step: "pick", account: null });
  });

  it("can't be asked for once the program is set up", async () => {
    const on = await mac({ token: true, picked: TOOL });
    expect(await press(on, "google/another")).toEqual({ step: "ready" });
  });
});

describe("a permission left out", () => {
  it("isn't used, the page says so, and a second sign-in goes on", async () => {
    const on = await mac({ next: [{ permissionMissing: true }, {}] });
    expect(await signIn(on)).toEqual({ step: "google", state: "signed-out", again: false, failed: "permission" });
    expect(token(on)).toBeUndefined();
    expect((await get(on.app, "/api/months")).status).toBe(409);

    expect(await signIn(on)).toMatchObject({ step: "pick" });
    expect(await press(on, "tool-spreadsheet", { id: TOOL })).toEqual({ step: "ready" });
  });
});

describe("another tool spreadsheet", () => {
  const change = (on: Mac) => post(on.app, "/api/setup/tool-spreadsheet/change");
  /** Every spreadsheet's cells and every file in Drive. */
  const records = ({ fakes }: Mac) => JSON.stringify([fakes.sheet(TOOL).tabs, fakes.drive.files]);

  it("is picked from the app, and the old one's lock and log stay as they are", async () => {
    const on = await mac({ token: true, picked: TOOL });
    const { runId } = await json<{ runId: string }>(post(on.app, "/api/runs", { kind: "mark-no-receipt" }));
    expect((await events(on.app, runId)).at(-1)).toMatchObject({ outcome: "finished" });
    const was = records(on);

    expect(await json(change(on))).toEqual({ step: "pick", account: "admin@example.org", changing: true });
    // Until then nothing else is read or started.
    expect((await post(on.app, "/api/runs", { kind: "mark-no-receipt" })).status).toBe(409);
    expect(on.setup.readPicked()).toBe(TOOL);

    expect(await press(on, "tool-spreadsheet", { id: OTHER_TOOL })).toEqual({ step: "ready" });
    expect(on.setup.readPicked()).toBe(OTHER_TOOL);
    expect((await json<SettingsView>(get(on.app, "/api/settings"))).problem).toBeNull();
    expect(on.ctx.settings.latest().testToolSpreadsheetId).toBe(OTHER_TOOL);
    expect(records(on)).toBe(was);
  });

  it("isn't changed by Cancel, nor by a pick whose Settings can't be used", async () => {
    const on = await mac({ token: true, picked: TOOL });
    await change(on);
    expect((await post(on.app, "/api/setup/tool-spreadsheet", { id: "demo-no-such-sheet" })).status).toBe(422);
    expect(await press(on, "tool-spreadsheet/keep")).toEqual({ step: "ready" });
    expect(on.setup.readPicked()).toBe(TOOL);
    expect((await get(on.app, "/api/months")).status).toBe(200);
  });

  it("isn't changed while a run on another Mac holds the lock, at the first click or at the pick", async () => {
    const on = await mac({ token: true, picked: TOOL });
    plantSupportRun(on.fakes);
    const refused = await change(on);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toMatch(/^A run is going on another Mac: /);
    expect(await view(on)).toEqual({ step: "ready" });

    on.fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid.splice(1);
    expect((await change(on)).status).toBe(200);
    plantSupportRun(on.fakes);
    expect((await post(on.app, "/api/setup/tool-spreadsheet", { id: OTHER_TOOL })).status).toBe(409);
    expect(on.setup.readPicked()).toBe(TOOL);
    expect(lockRecord(on.fakes).what).toBe("Fill categories");
  });

  it("isn't changed while a click's change is being saved", async () => {
    const on = await mac({ token: true, picked: TOOL });
    let saved = (): void => {};
    const saving = on.ctx.lifetime.whileSaving(() => new Promise<void>((resolve) => (saved = resolve)));
    expect(await json(change(on))).toEqual({ error: KEEP_TOOL.inUse });
    saved();
    await saving;
    expect((await change(on)).status).toBe(200);
  });

  it("isn't changed when a click's change starts while Google is still being asked", async () => {
    const on = await mac({ token: true, picked: TOOL });
    const { openSheets } = on.fakes;
    let answer = (): void => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    let asked = false;
    on.fakes.openSheets = async (target) => {
      if (target.id === TOOL) {
        asked = true;
        await held;
      }
      return openSheets.call(on.fakes, target);
    };
    const changed = json(change(on));
    await expect.poll(() => asked).toBe(true);
    let saved = (): void => {};
    const saving = on.ctx.lifetime.whileSaving(() => new Promise<void>((resolve) => (saved = resolve)));
    answer();

    expect(await changed).toEqual({ error: KEEP_TOOL.inUse });
    expect(await view(on)).toEqual({ step: "ready" });
    saved();
    await saving;
  });

  it("isn't changed while Google can't say, and is when this account can't open the old one", async () => {
    for (const [err, status] of [
      [googleDown(TOOL), 409],
      [Object.assign(new Error("Quota exceeded"), { status: 429 }), 409],
      [Object.assign(new Error("The caller does not have permission"), { status: 403 }), 200],
      [Object.assign(new Error("Requested entity was not found."), { status: 404 }), 200],
    ] as const) {
      const on = await mac({ token: true, picked: TOOL });
      const { openSheets } = on.fakes;
      on.fakes.openSheets = (target) => (target.id === TOOL ? Promise.reject(err) : openSheets.call(on.fakes, target));
      const res = await change(on);
      expect([err.message, res.status]).toEqual([err.message, status]);
      if (status === 409) expect(await res.json()).toEqual({ error: KEEP_TOOL.unknown });
      expect(on.served.join("\n")).not.toContain(TOOL);
    }
  });

  /** A Mac whose tool spreadsheet has the import record, with no import in it yet. */
  async function withRecord() {
    const setup = new FakeSetup({ token: true, picked: TOOL, found: FOUND });
    const w = await world({ app: { program: launchFromDataFolder(null), setup: { ports: setup, data: setup } } });
    w.fakes.whoAmI = async () => setup.account;
    await addOtherTool(w);
    w.finance.tab(SEPTEMBER).grid.splice(1);
    w.finance.tabs = w.finance.tabs.filter((t) => t.title !== LEDGER_TAB);
    await w.tool.addTab(LEDGER_TAB, record());
    return { ...w, setup };
  }

  /** The same, after an import whose rows are in the finance sheet and whose lines aren't in the record. */
  async function withStoppedImport() {
    const on = await withRecord();
    const send = async (path: string, digest?: string) => {
      const body = form(csv(...ALL));
      if (digest !== undefined) body.set("digest", digest);
      return (await on.app.request(path, { method: "POST", headers: withCookie, body })).json() as Promise<{
        digest: string;
        runId: string;
      }>;
    };
    const { batchUpdate } = on.tool;
    on.tool.batchUpdate = () => Promise.reject(googleDown(TOOL));
    const { runId } = await send("/api/import", (await send("/api/import/preview")).digest);
    expect((await events(on.app, runId)).at(-1)).toMatchObject({ outcome: "failed" });
    on.tool.batchUpdate = batchUpdate;
    return on;
  }
  const refusal = async (on: Mac) => ((await (await change(on)).json()) as { error?: string }).error;

  it("isn't changed while an import there hasn't finished, and is once it has", async () => {
    // An empty record, with no import yet, holds nothing back.
    expect((await change(await withRecord())).status).toBe(200);

    const on = await withStoppedImport();
    expect(await refusal(on)).toBe(KEEP_TOOL.unfinished);
    expect(on.setup.readPicked()).toBe(TOOL);

    const { digest } = await json<{ digest: string }>(get(on.app, "/api/import/unfinished"));
    const finish = await json<{ runId: string }>(post(on.app, "/api/import/finish", { digest }));
    expect((await events(on.app, finish.runId)).at(-1)).toMatchObject({ outcome: "finished" });
    expect((await change(on)).status).toBe(200);
  });

  it("says what to do about an import the app can't finish, and is changed once that is done", async () => {
    const on = await withStoppedImport();
    // Somebody deletes one of its rows, so which of them landed isn't sure.
    on.finance.tab(SEPTEMBER).grid.pop();
    const why = await refusal(on);
    expect(why).toMatch(/^The app can't tell for certain whether the last import's rows are in the finance sheet\./);
    expect(why).toContain("Rows to look for: 3 in September 2026 and 1 in October 2026.");
    expect(why!.endsWith(KEEP_TOOL.byHand)).toBe(true);
    expect(why).not.toContain("Try again in a moment");

    const [stopped] = loggedImports(await readLog(on.fakes, on.toolFolder));
    const line = (tab: string) =>
      ["by hand", "05.09.2026", "-1", "Typed", tab, stopped!.importedAt!, "made-up.csv", ""].map((t) => cell(t));
    on.tool.tab(LEDGER_TAB).grid.push(...stopped!.rows.map((r) => line(r.tab)));
    expect((await change(on)).status).toBe(200);
  });

  it("says what to do about a record or a lock that somebody edited, and is changed once it's back", async () => {
    for (const tab of [LEDGER_TAB, RUN_LOCK_TAB]) {
      const on = await withRecord();
      const { grid } = on.tool.tab(tab);
      const was = structuredClone(grid);
      for (const row of grid) row.splice(0, row.length, cell("typed over"));
      expect([tab, await refusal(on)]).toEqual([tab, KEEP_TOOL.edited]);
      grid.splice(0, grid.length, ...was);
      expect((await change(on)).status).toBe(200);
    }
  });

  const status = (code: number, message = "Made up") => Object.assign(new Error(message), { status: code });

  it("is changed when this account can't see the old one's drive or finance sheet, also with an import left there", async () => {
    for (const err of [new SharedDriveNotSeenError("No such drive"), status(404), status(403)]) {
      const on = await withStoppedImport();
      on.fakes.openDrive = () => Promise.reject(err);
      expect([err.message, (await change(on)).status]).toEqual([err.message, 200]);
    }
    const on = await withStoppedImport();
    const { openSheets } = on.fakes;
    on.fakes.openSheets = (target) =>
      target.id === FINANCE ? Promise.reject(status(403)) : openSheets.call(on.fakes, target);
    expect((await change(on)).status).toBe(200);
  });

  it("waits while Google doesn't answer for the drive, and says when this Mac isn't signed in any more", async () => {
    for (const [err, sentence] of [
      [googleDown(TOOL), KEEP_TOOL.unknown],
      [status(503), KEEP_TOOL.unknown],
      [status(403, "User rate limit exceeded."), KEEP_TOOL.unknown],
      [status(403, "Daily Limit Exceeded"), KEEP_TOOL.unknown],
      [new AuthError("Google token was revoked"), KEEP_TOOL.signedOut],
    ] as const) {
      const on = await withRecord();
      on.fakes.openDrive = () => Promise.reject(err);
      expect([err.message, await refusal(on)]).toEqual([err.message, sentence]);
    }
  });

  it("stays while the import record can't be read, and says to try again when that may help", async () => {
    // It doesn't say that no run could be looked for: by here one was.
    expect(KEEP_TOOL.unknown).toBe(
      "The app couldn't check the tool spreadsheet this Mac uses now. Nothing was changed. Try again in a moment.",
    );
    for (const [err, sentence] of [
      [googleDown(TOOL), KEEP_TOOL.unknown],
      [status(429), KEEP_TOOL.unknown],
      [new AuthError("Google token was revoked"), KEEP_TOOL.signedOut],
      // An import may be left in it, so this isn't the account that can't work there.
      [status(403), KEEP_TOOL.edited],
    ] as const) {
      const on = await withStoppedImport();
      const readCells = on.tool.readCells.bind(on.tool);
      on.tool.readCells = async (title, range) => {
        if (title === LEDGER_TAB) throw err;
        return readCells(title, range);
      };
      expect([err.message, await refusal(on)]).toEqual([err.message, sentence]);
      on.tool.readCells = readCells;
      expect(await refusal(on)).toBe(KEEP_TOOL.unfinished);
    }
  });

  it("names two logs of one year, and a Shared drive to fix, instead of asking to try again", async () => {
    const two = await withStoppedImport();
    two.fakes.drive.placeSpreadsheet(two.toolFolder, "demo-second-log", "Log 2026");
    expect(await refusal(two)).toMatch(/holds more than one log named "Log 2026"\. Support has to remove one/);

    const blank = await withRecord();
    blank.tool.tab(SETTINGS_TAB).grid.find((r) => r[0]!.text === "Shared drive")![1] = cell("");
    blank.fakes.openDrive = () => Promise.reject(new SharedDriveNotSeenError("No such drive"));
    expect(await refusal(blank)).toMatch(/Shared drive: Fill in its Value\./);
  });

  describe("with another account on the way", () => {
    /** Support's pick, after a whole sign-in with the wrong account. */
    async function switched() {
      const on = await mac({ token: true, picked: TOOL, next: [{ as: WRONG }] });
      const old = token(on);
      await change(on);
      await press(on, "google/another");
      expect(await signIn(on)).toEqual({ step: "pick", account: "private@example.com", changing: true });
      expect(token(on)).not.toBe(old);
      return { on, old };
    }
    const before = { step: "pick", account: "admin@example.org", changing: true };

    it("Cancel brings the old account back with the old spreadsheet, for every program's ports", async () => {
      const { on, old } = await switched();
      const made = portsMade(on);
      expect([made(), made()]).toEqual([1, 1]);
      expect(await press(on, "tool-spreadsheet/keep")).toEqual({ step: "ready" });
      expect([token(on), on.setup.readPicked()]).toEqual([old, TOOL]);
      expect(made()).toBe(2);
      expect([...on.setup.files.keys()].sort()).toEqual(["google-token.json", "tool-spreadsheet.json"]);
      expect(await json(change(on))).toEqual(before);
    });

    it("so does a relaunch before anything was picked", async () => {
      const { on, old } = await switched();
      const { app } = buildApp({
        on: { fakes: on.fakes, toolFolder: on.toolFolder },
        program: launchFromDataFolder(null),
        setup: { ports: on.setup, data: on.setup },
      });
      expect(await json(get(app, "/api/setup"))).toEqual({ step: "ready" });
      expect(token(on)).toBe(old);
    });

    it("a second switch still leads back to the first account", async () => {
      const { on, old } = await switched();
      on.setup.next.push({ as: { account: "Third person (third@example.com)", found: [] } });
      await press(on, "google/another");
      expect(await signIn(on)).toMatchObject({ account: "third@example.com" });
      await press(on, "tool-spreadsheet/keep");
      expect(token(on)).toBe(old);
    });

    it("the pick settles it: the new account stays, and the old sign-in is gone from this Mac", async () => {
      const { on, old } = await switched();
      expect(await press(on, "tool-spreadsheet", { id: OTHER_TOOL })).toEqual({ step: "ready" });
      expect(token(on)).not.toBe(old);
      expect([...on.setup.files.keys()].sort()).toEqual(["google-token.json", "tool-spreadsheet.json"]);
      await change(on);
      expect(await press(on, "tool-spreadsheet/keep")).toEqual({ step: "ready" });
      expect(token(on)).not.toBe(old);
    });

    /** Use This Spreadsheet, held where Google is asked for the finance sheet until `meanwhile` has happened. */
    async function pickWhile(on: Mac, meanwhile: () => Promise<unknown>): Promise<Response> {
      const { openSheets } = on.fakes;
      let answer = (): void => {};
      const held = new Promise<void>((resolve) => (answer = resolve));
      let asked = false;
      on.fakes.openSheets = async (target) => {
        if (target.id === FINANCE) {
          asked = true;
          await held;
        }
        return openSheets.call(on.fakes, target);
      };
      const picking = post(on.app, "/api/setup/tool-spreadsheet", { id: OTHER_TOOL });
      await expect.poll(() => asked).toBe(true);
      on.fakes.openSheets = openSheets;
      await meanwhile();
      answer();
      return picking;
    }

    it("a Cancel while the pick is still being checked wins: the old account never gets the new spreadsheet", async () => {
      const { on, old } = await switched();
      const res = await pickWhile(on, () => press(on, "tool-spreadsheet/keep"));
      expect([token(on), on.setup.readPicked()]).toEqual([old, TOOL]);
      expect([res.status, await res.json()]).toEqual([200, { step: "ready" }]);
    });

    it("nor does a pick checked with one account count once Use Another Account was clicked", async () => {
      const { on } = await switched();
      const res = await pickWhile(on, () => press(on, "google/another"));
      expect(on.setup.readPicked()).toBe(TOOL);
      expect(await res.json()).toEqual({ step: "google", state: "switching", failed: false });
    });

    it("a second start of the app puts the old account back, and the first one's pick then changes nothing", async () => {
      const { on, old } = await switched();
      const second = buildApp({
        on: { fakes: on.fakes, toolFolder: on.toolFolder },
        program: launchFromDataFolder(null),
        setup: { ports: on.setup, data: on.setup },
      });
      expect(await json(get(second.app, "/api/setup"))).toEqual({ step: "ready" });
      const made = portsMade(on);
      expect([made(), made()]).toEqual([1, 1]);
      expect(await press(on, "tool-spreadsheet", { id: OTHER_TOOL })).toEqual({ step: "ready" });
      expect([token(on), on.setup.readPicked()]).toEqual([old, TOOL]);
      expect(made()).toBe(2);
    });

    it("nor does a second start before Google's page is finished lose the way back", async () => {
      const on = await mac({ token: true, picked: TOOL, next: [{ as: WRONG }] });
      const old = token(on);
      await change(on);
      await press(on, "google/another");
      buildApp({
        on: { fakes: on.fakes, toolFolder: on.toolFolder },
        program: launchFromDataFolder(null),
        setup: { ports: on.setup, data: on.setup },
      });
      expect(await signIn(on)).toMatchObject({ account: "private@example.com" });
      await press(on, "tool-spreadsheet/keep");
      expect([token(on), on.setup.readPicked()]).toEqual([old, TOOL]);
    });

    it.each(["google/cancel", "tool-spreadsheet/keep"])(
      "Google's page left open can't switch anything after %s",
      async (cancel) => {
        const on = await mac({ token: true, picked: TOOL, next: [{ as: WRONG }] });
        const old = token(on);
        await change(on);
        await press(on, "google/another");
        await press(on, "google");
        const after = await press(on, cancel);
        on.setup.finishSignIn();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(await view(on)).toEqual(after);
        expect(token(on)).toBe(old);
      },
    );
  });

  it("isn't picked with an account that can't open its finance sheet: the pick says so, in one read", async () => {
    const on = await mac({ token: true });
    const { openSheets } = on.fakes;
    let asked = 0;
    on.fakes.openSheets = (target) => {
      if (target.id !== FINANCE) return openSheets.call(on.fakes, target);
      asked++;
      return Promise.reject(status(403));
    };
    const res = await post(on.app, "/api/setup/tool-spreadsheet", { id: TOOL });
    expect([res.status, await res.json()]).toEqual([422, { error: SETUP_TEXT.financeShut }]);
    expect(asked).toBe(1);
    expect(on.setup.readPicked()).toBeNull();
    expect(on.served.join("\n")).not.toContain(FINANCE);

    // Google not answering for it is no reason to refuse: the months say so, and try again.
    on.fakes.openSheets = (target) =>
      target.id === FINANCE ? Promise.reject(googleDown(FINANCE)) : openSheets.call(on.fakes, target);
    expect((await post(on.app, "/api/setup/tool-spreadsheet", { id: TOOL })).status).toBe(200);
  });

  it("isn't there under npm run app, which picks none", async () => {
    const { app } = buildApp();
    expect(await json(get(app, "/api/setup"))).toEqual({ step: "ready", checkout: true });
    expect((await post(app, "/api/setup/tool-spreadsheet/change")).status).toBe(409);
  });
});

describe("what stays out of the log, a report and every other answer", () => {
  it("is the token and either account's address", async () => {
    const on = await mac({ next: [{ as: WRONG }, { permissionMissing: true }, { as: RIGHT }] });
    await signIn(on);
    const said = [await press(on, "google/another"), await signIn(on)];
    await signIn(on);
    said.push(await press(on, "tool-spreadsheet", { id: TOOL }));
    for (const path of ["/api/settings", "/api/months", "/api/support", "/api/about"])
      said.push(await json(get(on.app, path)));
    const words = "Google asked twice.";
    const report = await json<ReportPreview>(post(on.app, "/api/problems/report/preview", { problemId: null, words }));
    expect(report.text).toContain(words);
    expect(on.served.join("\n")).toContain("Google sign-in: ");
    expect([JSON.stringify(said), report.text, ...on.served].join("\n")).not.toMatch(
      /private@example\.com|admin@example\.org|Private person|sandbox-(access|refresh)-token/,
    );
  });
});
