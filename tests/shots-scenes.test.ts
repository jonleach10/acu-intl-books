// The screenshot stage's scenes (docs/sandbox.md, Stage 2) are data: the browser only follows their steps. These
// tests check the data, and that each scene's setup gives the screen it means to show, through the run panel's view
// model and the server's answers, without a browser.

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type {
  AboutView,
  AmazonRefusal,
  AmazonView,
  CashPreview,
  CashWaiting,
  ClosedItemsView,
  ImportPreview,
  ItemDetail,
  ItemRefused,
  ItemView,
  LineDetail,
  LineOffer,
  LineRefused,
  LineSaved,
  LockView,
  LogChangeView,
  LogView,
  MonthsView,
  FinishPreview,
  FormFiled,
  FormNotFiled,
  FoundBankLines,
  PreparedForms,
  OfferTaken,
  ReceiptFiled,
  ReceiptNotFiled,
  Refused,
  ReportPreview,
  RuleOfferAnswer,
  RulePreview,
  RuleRefused,
  RuleSaved,
  RulesView,
  RunView,
  ScanDetail,
  SettingsView,
  SetupView,
  SupportView,
  ToolSpreadsheetChoice,
  ToolSpreadsheetList,
  UndoDone,
  UndoPreview,
  WaitingReceipts,
} from "../src/app/api";
import { QUIT_WHILE_RUNNING } from "../src/app/server/lifetime";
import { ROUTES, type RouteModule } from "../src/app/server/routes";
import { amazonPanelReducer, amazonPanelView, initialAmazonPanel } from "../src/app/web/amazon-panel";
import { IMPORT_WORDS } from "../src/app/web/bank-import-view";
import { cashPage } from "../src/app/web/cash-page";
import { initialLifetime, lifetimeReducer, lifetimeView } from "../src/app/web/lifetime-view";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { VERSION } from "../src/shared/version";
import { monthPage, pageAtFirst } from "../src/app/web/month-view";
import { initialPanel, panelReducer, panelView, type PanelView } from "../src/app/web/run-panel";
import { initialRuns, runsReducer, runsView } from "../src/app/web/runs-view";
import { initialSetup, setupReducer, setupScreenView } from "../src/app/web/setup-view";
import { type Scene, SCENES, shotFiles } from "../src/sandbox/shots/scenes";
import { type Setup, SETUPS, type Stage } from "../src/sandbox/shots/stage";
import { type Opened, opened, staged } from "./helpers/shots-stage";
import { WHOLE_CYCLE } from "./helpers/whole-cycle";

const SCENES_DIR = join(import.meta.dirname, "../src/sandbox/shots/scenes");
const ROUTES_DIR = join(import.meta.dirname, "../src/app/server/routes");

const stages = new Map<Setup, Promise<Stage>>();
/** One staged app per setup, for the cases that only read it. A case that sends it a POST stages its own. */
function stageOf(setup: Setup): Promise<Stage> {
  const stage = stages.get(setup) ?? staged(setup);
  stages.set(setup, stage);
  return stage;
}
/** The shared app of a setup, as the admin's browser opens it, with no way to send it a POST. */
async function onlyRead(setup: Setup): Promise<Pick<Opened, "get">> {
  const { get } = await opened(await stageOf(setup));
  return { get };
}

/**
 * A folder's listing as it is, and with a stray `.DS_Store`, which Finder leaves in a folder it has shown (the repo's
 * .gitignore lists it). The module files are the same in both, so a test over the folder should pass with either.
 */
function listings(dir: string): [string, string[]][] {
  const listing = readdirSync(dir);
  return [
    ["as it is", listing],
    ["with a stray .DS_Store", [...listing, ".DS_Store"].sort()],
  ];
}

/** The module files in a folder's listing: its .ts files, so a stray entry such as `.DS_Store` is never imported. */
function moduleFiles(listing: string[]): string[] {
  return listing.filter((f) => f.endsWith(".ts"));
}

/** Every value the module files in a folder's listing export. */
async function exportsOf(dir: string, listing: string[]): Promise<unknown[]> {
  const exported = await Promise.all(
    moduleFiles(listing).map(async (f) => Object.values((await import(join(dir, f))) as Record<string, unknown>)),
  );
  return exported.flat();
}

describe("the scenes", () => {
  it("have unique names, and so do their shots", () => {
    const names = SCENES.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
    const shots = SCENES.flatMap((s) => s.steps.flatMap((step) => (step.do === "shot" ? [step.name] : [])));
    expect(new Set(shots).size).toBe(shots.length);
    for (const name of [...names, ...shots]) expect(name).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });

  it("each open the app first and end in a shot", () => {
    for (const scene of SCENES) {
      expect([scene.name, scene.steps[0]?.do]).toEqual([scene.name, "open"]);
      expect([scene.name, scene.steps.at(-1)?.do]).toEqual([scene.name, "shot"]);
    }
  });

  it("wait for text before every shot, so a shot is never of a screen still loading", () => {
    for (const scene of SCENES)
      scene.steps.forEach((step, i) => {
        if (step.do === "shot")
          expect([scene.name, step.name, scene.steps[i - 1]?.do]).toEqual([scene.name, step.name, "expectText"]);
      });
  });

  it("wait, after a chosen file, for words that aren't on every Bank Import screen, such as a refusal's button", () => {
    const says = JSON.stringify(IMPORT_WORDS).toLowerCase();
    for (const scene of SCENES) {
      const chosen = scene.steps.findIndex((s) => s.do === "giveFile");
      if (chosen === -1) continue;
      let own = false;
      for (const step of scene.steps.slice(chosen)) {
        if (step.do === "giveFile" || step.do === "click") own = false;
        if (step.do === "expectText") own ||= !says.includes(step.text.toLowerCase());
        if (step.do === "shot") expect([scene.name, step.name, own]).toEqual([scene.name, step.name, true]);
      }
    }
  });

  it("release every hold they make, after it", () => {
    for (const scene of SCENES) {
      const holds = scene.steps.flatMap((s, i) => (s.do === "hold" ? [i] : []));
      const releases = scene.steps.flatMap((s, i) => (s.do === "release" ? [i] : []));
      expect([scene.name, holds.length]).toEqual([scene.name, releases.length]);
      holds.forEach((h, n) => expect(releases[n]!).toBeGreaterThan(h));
    }
  });

  it("cover Months and the run panel, in every setup, at the Mac's width, a narrow one and one narrow enough to stack the table", () => {
    expect(new Set(SCENES.map((s) => s.setup))).toEqual(new Set(SETUPS));
    expect(SCENES.map((s) => s.viewport.width)).toEqual(expect.arrayContaining([1280, 760, 680]));
  });

  it.each(listings(SCENES_DIR))(
    "list every scene of every feature file in src/sandbox/shots/scenes/, each once, with the folder's listing %s",
    async (_how, listing) => {
      const featureScenes = (await exportsOf(SCENES_DIR, listing)).filter(isSceneList).flat();
      expect(featureScenes.length).toBe(SCENES.length);
      for (const scene of featureScenes)
        expect([scene.name, SCENES.filter((listed) => listed === scene).length]).toEqual([scene.name, 1]);
    },
  );

  it("number their shots across the run, as the PNG files are named", () => {
    const files = shotFiles(SCENES);
    expect(files[0]).toBe("01-months.png");
    expect(files).toContain("04-run-going.png");
    expect(files.every((f, i) => f.startsWith(`${String(i + 1).padStart(2, "0")}-`))).toBe(true);
  });
});

/** The demo's own tool spreadsheet in the pick's list: the test copy. */
async function toolChoice(app: Opened): Promise<ToolSpreadsheetChoice> {
  const { choices } = (await (await app.get("/api/setup/tool-spreadsheets")).json()) as ToolSpreadsheetList;
  return choices.find((c) => c.testCopy)!;
}

/**
 * First run's card on load, from the server's answers through its view model (#78, 78d): its words, with the pick's
 * list read when it shows. Null once setup is ready, as it is in every setup but the first-run ones.
 */
async function setupOnLoad(app: Pick<Opened, "get">): Promise<string | null> {
  let state = setupReducer(initialSetup, {
    type: "setup",
    setup: (await (await app.get("/api/setup")).json()) as SetupView,
  });
  if (setupScreenView(state).readList) {
    const res = await app.get("/api/setup/tool-spreadsheets");
    state = setupReducer(
      state,
      res.status === 200
        ? { type: "list", choices: ((await res.json()) as ToolSpreadsheetList).choices }
        : { type: "list-failed", message: ((await res.json()) as { error: string }).error },
    );
  }
  const { ready, screen } = setupScreenView(state);
  if (ready || screen === null) return null;
  const listed = screen.pick?.choices.flatMap((c) => [c.name, c.mark, c.folder]) ?? [];
  return [screen.title, ...screen.text, ...listed, screen.problem].filter((t) => t !== null).join("\n");
}

/** What the screen shows on load, from the server's answers: first run's card, or the panel's view and the months. */
async function screenOnLoad(setup: Setup): Promise<{ panel: PanelView; months: string; setup: string | null }> {
  const app = await onlyRead(setup);
  const card = await setupOnLoad(app);
  if (card !== null) return { panel: panelView(initialPanel), months: "", setup: card };
  const lock = (await (await app.get("/api/lock")).json()) as LockView;
  const res = await app.get("/api/months");
  const months =
    res.status === 200
      ? `Each month's bank lines on the ${((await res.json()) as MonthsView).sheet}`
      : ((await res.json()) as { error: string }).error;
  return { panel: panelView(panelReducer(initialPanel, { type: "lock", lock })), months, setup: null };
}

describe("each setup gives the screen its scenes mean to show", WHOLE_CYCLE, () => {
  it("finished-demo: the months, and Start ready", async () => {
    const { panel, months } = await screenOnLoad("finished-demo");
    expect(panel).toMatchObject({ banner: null, notice: null, start: { disabled: false } });
    expect(months).toBe("Each month's bank lines on the test copy");
  });

  it("held-by-support: the read-only banner names support's run, and Start waits", async () => {
    const { panel } = await screenOnLoad("held-by-support");
    expect(panel.banner).toMatch(
      /^A run is going on another Mac: Mark rows that need no receipt, started by Support .*1 of 2: /,
    );
    expect(panel.start).toMatchObject({ disabled: true, reason: panel.banner });
    expect(panel.stop.shown).toBe(false);
  });

  it("held-on-this-mac: the same, and the banner names no other Mac", async () => {
    const { panel } = await screenOnLoad("held-on-this-mac");
    expect(panel.banner).toMatch(/^A run is going: Mark rows that need no receipt, started by Support .*1 of 2: /);
    expect(panel.start.disabled).toBe(true);
  });

  it.each([
    ["starts-on-another-mac", "A run is going on another Mac: Mark rows"],
    ["starts-on-this-mac", "A run is going: Mark rows"],
  ] as const)("%s: Start is offered, then refused, and the banner shows", async (setup, words) => {
    const app = await opened(await staged(setup));
    const first = (await (await app.get("/api/lock")).json()) as LockView;
    expect(panelView(panelReducer(initialPanel, { type: "lock", lock: first })).start.disabled).toBe(false);

    const refused = await app.post("/api/runs", { kind: "mark-no-receipt" });

    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error.startsWith(words)).toBe(true);
    const lock = (await (await app.get("/api/lock")).json()) as LockView;
    expect(panelView(panelReducer(initialPanel, { type: "lock", lock })).banner?.startsWith(words)).toBe(true);
  });

  it("no-tool-spreadsheet: a notice, and Start unavailable", async () => {
    const { panel } = await screenOnLoad("no-tool-spreadsheet");
    expect(panel.notice).toMatch(/tool spreadsheet/);
    expect(panel.start.disabled).toBe(true);
  });

  it("sheet-unreadable: the months can't be read, and the panel still works", async () => {
    const { panel, months } = await screenOnLoad("sheet-unreadable");
    expect(months).toMatch(/^Couldn't read the sheet\./);
    expect(panel.start.disabled).toBe(false);
  });

  it("finished-demo: Amazon is signed in after step 13, so no Amazon banner", async () => {
    const app = await onlyRead("finished-demo");
    expect(await (await app.get("/api/amazon")).json()).toEqual({ state: "signed-in", runRefused: null });
  });

  it("amazon-signed-out: the Amazon banner, then Sign In to Amazon leaves the window open with Cancel (#69)", async () => {
    const app = await opened(await staged("amazon-signed-out"));
    const view = (await (await app.get("/api/amazon")).json()) as AmazonView;
    const banner = amazonPanelView(amazonPanelReducer(initialAmazonPanel, { type: "view", view })).banner;
    expect(banner?.text).toBe("Amazon is signed out, so Amazon rows can't get their invoices.");
    const signingIn = (await (await app.post("/api/amazon/sign-in", {})).json()) as AmazonView;
    expect(signingIn.state).toBe("signing-in");
    expect((await app.post("/api/runs", { kind: "mark-no-receipt" })).status).toBe(202);
  });

  it("amazon-run: Start is answered 428 naming the run, and Sign In Now waits for the window (#69)", async () => {
    const app = await opened(await staged("amazon-run"));
    const res = await app.post("/api/runs", { kind: "mark-no-receipt" });
    expect(res.status).toBe(428);
    const refusal = (await res.json()) as AmazonRefusal;
    expect(refusal.run).toBe("Mark rows that need no receipt");
    const then = (await (await app.post("/api/amazon/sign-in", { then: "mark-no-receipt" })).json()) as AmazonView;
    expect(then).toMatchObject({
      state: "signing-in",
      then: '"Mark rows that need no receipt" starts once you\'re signed in.',
    });
  });

  /** Each month's state, needs-you count and notes, as GET /api/months gives them. */
  async function monthStates(setup: Setup) {
    const app = await onlyRead(setup);
    const view = (await (await app.get("/api/months")).json()) as MonthsView;
    return {
      months: view.months.map((m) => [m.name, m.state, m.needsYou, m.notes]),
      year: view.year,
    };
  }

  it("finished-demo: both demo months Needs You, a waiting bank line, and September's cash note (#57)", async () => {
    const { months, year } = await monthStates("finished-demo");
    expect(months).toEqual([
      ["October 2026", "needs-you", expect.any(Number), []],
      ["September 2026", "needs-you", expect.any(Number), ["Cash unaccounted: €76.60."]],
    ]);
    expect(year!.waiting).toBeGreaterThan(0);
  });

  // With the planted cash-carry-over (#65a), October has a Cash payment and no withdrawal, and is still Done.
  it("all-done: every gap filled by hand and the cash entered, so every month is Done (#57)", async () => {
    const { months, year } = await monthStates("all-done");
    expect(months).toEqual([
      ["October 2026", "done", 0, []],
      ["September 2026", "done", 0, []],
    ]);
    expect(year).toMatchObject({ waiting: 0, needsYou: 0, doneNote: "100% of bank lines" });
  });

  it("waiting-only: only the bank lines still in their wait lack a receipt, so October waits and September is Done (#57)", async () => {
    const { months, year } = await monthStates("waiting-only");
    expect(months).toEqual([
      ["October 2026", "waiting", 0, []],
      ["September 2026", "done", 0, []],
    ]);
    // recent-no-receipt's row, and the other vendor's of same-amount-two-vendors.
    expect(year).toMatchObject({ waiting: 2, needsYou: 0, needsYouNote: "" });
  });

  it("rows-done-cash-open: every row filled but September's cash, so September Needs You with no bank line that does (#57)", async () => {
    const { months } = await monthStates("rows-done-cash-open");
    expect(months).toEqual([
      ["October 2026", "done", 0, []],
      ["September 2026", "needs-you", 0, ["Cash unaccounted: €76.60."]],
    ]);
  });

  it("typed-by-hand: a cash amount in words and an outdated N/A, so September isn't Done, and each is named", async () => {
    const { months } = await monthStates("typed-by-hand");
    expect(months).toEqual([
      ["October 2026", "done", 0, []],
      [
        "September 2026",
        "needs-you",
        1,
        [
          "Cash unaccounted: €76.60.",
          "The amount of the cash line Muster Wochenmarkt on 30.09.2026 can't be read. Ask support to correct it.",
        ],
      ],
    ]);
  });

  it("loose-receipts: receipts that name lines and none, one of each other sort of item, and one in no month", async () => {
    const view = (await (await (await onlyRead("loose-receipts")).get("/api/months")).json()) as MonthsView;
    const page = (key: string) => {
      const shown = monthPage(view, key, pageAtFirst);
      if ("noTab" in shown) throw new Error(shown.noTab);
      return shown;
    };
    const [october, september] = [page("2026-10"), page("2026-09")];

    expect(view.items).toMatchObject({ missing: null, noMonth: expect.stringMatching(/^1 item /) });
    expect(october.others).toHaveLength(1);
    // The unsure receipt names a gap and the copy a finished line; the others name none.
    expect(october.loose.flatMap((s) => s.folds)).toEqual(["finished"]);
    const names = view.items.open.flatMap(({ names: n }) => (n?.lines.length ? [`${n.as} ${n.lines.length}`] : []));
    expect(names.sort()).toEqual(["choice 1", "choice 2", "copy 1"]);
    expect(september.gaps.at(-1)).toMatchObject({ category: null, amount: "€76.60" });
    expect(october.gaps.flatMap((r) => r.tag ?? [])).toEqual(["Waiting for the Vendor"]);
  });

  it("closed-items: one that a run closed, whose reopening undoes the filing, and one the admin dismissed", async () => {
    const app = await opened(await staged("closed-items"));
    const { closed } = (await (await app.get("/api/items/closed?month=2026-10")).json()) as ClosedItemsView;
    expect(closed.map((c) => c.state).sort()).toEqual(["closed", "dismissed"]);
    const at = `/api/items/${closed.find((c) => c.state === "closed")!.id}`;
    const { seen, offers } = (await (await app.get(at)).json()) as ItemDetail;
    expect(offers.reopen).toBe(true);

    const refused = (await (await app.post(`${at}/reopen`, { seen })).json()) as ItemRefused;
    expect(refused.undo).toMatchObject({ undo: [{ effect: expect.stringContaining("Clears Receipt") }], kept: [] });
    expect((await app.post(`${at}/reopen`, { seen, digest: refused.undo!.digest })).status).toBe(200);
    expect(((await (await app.get(at)).json()) as ItemDetail).item.state).toBe("needs-you");
  });

  it("item-changes: a click finds the item labelled by somebody else since", async () => {
    const app = await opened(await staged("item-changes"));
    const { items } = (await (await app.get("/api/months")).json()) as MonthsView;
    const at = `/api/items/${items.open.find((i) => i.about === "file")!.id}`;
    const { seen, item } = (await (await app.get(at)).json()) as ItemDetail;
    expect(item.label).toBe("");

    const res = await app.post(`${at}/label`, { label: "Waiting for the Vendor", seen });

    expect([res.status, ((await res.json()) as ItemRefused).item?.item.label]).toEqual([409, "Ask Someone"]);
  });

  /** An October line with no Category, by its vendor, and what the screen asks and sends for it. */
  async function lineWithNoCategory(app: Pick<Opened, "get" | "post">, vendor: string) {
    const { months } = (await (await app.get("/api/months")).json()) as MonthsView;
    const { key } = months[0]!.lines.find((l) => l.vendor === vendor && l.category === "")!;
    const at = `/api/lines/${encodeURIComponent(key!)}`;
    const read = async () => (await (await app.get(at)).json()) as LineDetail;
    const save = async (category: string) => app.post(`${at}/category`, { category, seen: (await read()).seen });
    const offer = async () => (await (await app.post(`${at}/offer`, { set: ["category"] })).json()) as RuleOfferAnswer;
    return { read, save, offer };
  }

  it("offers-to-take: a rule to add with all three groups, and taking it fills four lines and proposes two", async () => {
    const app = await opened(await staged("offers-to-take"));
    const line = await lineWithNoCategory(app, "Gartenbau Muster am Alten Rathausplatz");
    await line.save("House Items");
    const { offer } = await line.offer();
    expect([offer!.side, offer!.rules.map((r) => r.kind)]).toEqual([null, ["add"]]);
    expect(offer!.rules[0]!.lines.category!.head).toBe(
      "Matches 8 bank lines: 4 filled now, 2 proposed for you to check.",
    );
    const at = `/api/offers/${offer!.id}`;
    const refused = (await (await app.post(`${at}/preview`, { bankText: "MUSTER CAFE" })).json()) as RuleOfferAnswer;
    expect(refused.offer!.rules[0]!.refusals).toMatchObject([
      { field: "Bank text starts with", sentence: expect.stringMatching(/^A rule already has this bank text\./) },
    ]);
    const taken = (await (await app.post(`${at}/take`, { rule: 0 })).json()) as OfferTaken;
    expect(taken).toMatchObject({ filled: 4, proposed: 2 });
    expect(taken.says).toMatch(/^4 bank lines are filled as this rule says\. 2 bank lines hold something else/);
  });

  it("offers-to-take: a line that nothing says the side of asks for it, and one with a rule offers to change that", async () => {
    const app = await opened(await staged("offers-to-take"));
    const club = await lineWithNoCategory(app, "Fiktiver Kulturverein");
    await club.save("Academic");
    const asks = await club.offer();
    expect([asks.offer!.side, asks.says]).toEqual(["out", [expect.stringMatching(/^This Category can be for/)]]);
    const utility = await lineWithNoCategory(app, "Muster Stadtwerke");
    await utility.save("Rent");
    const [rule] = (await utility.offer()).offer!.rules;
    expect([rule!.kind, rule!.says]).toEqual(["change", ["The vendor rule for MUSTER STADTWERKE gives Utilities."]]);
  });

  it("offer-takes-long: the gate holds an offer that is looked for, and another line is saved meanwhile", async () => {
    const stage = await staged("offer-takes-long");
    const app = await opened(stage);
    const gardener = await lineWithNoCategory(app, "Gartenbau Muster am Alten Rathausplatz");
    const utility = await lineWithNoCategory(app, "Muster Stadtwerke");
    await stage.gate.hold(1);
    await gardener.save("House Items");
    const looking = gardener.offer();
    await stage.gate.reached;
    expect((await utility.save("Rent")).status).toBe(200);
    stage.gate.release();
    expect((await looking).offer!.rules).toHaveLength(1);
  });

  it("offer-half-taken: the rule and its lines are in, the proposals aren't, and the same take adds them", async () => {
    const app = await opened(await staged("offer-half-taken"));
    const line = await lineWithNoCategory(app, "Gartenbau Muster am Alten Rathausplatz");
    await line.save("House Items");
    const at = `/api/offers/${(await line.offer()).offer!.id}/take`;
    const take = async () => (await (await app.post(at, { rule: 0 })).json()) as OfferTaken;
    const half = await take();
    expect(half).toMatchObject({ filled: 4, proposed: 0, problemId: expect.any(String) });
    expect(half.missed).toMatch(/^The proposals couldn't be added/);
    const whole = await take();
    expect(whole).toMatchObject({ filled: 4, proposed: 2, change: half.change });
    expect(whole).not.toHaveProperty("problemId");
  });

  it("offers-to-take: a line with a rule's proposal, and one with a proposal for each cell", async () => {
    const app = await onlyRead("offers-to-take");
    const { items } = (await (await app.get("/api/months")).json()) as MonthsView;
    const on = (vendor: string) => items.open.filter((i) => i.month?.month === 10 && i.line?.vendor === vendor);
    expect(on("Muster Café")).toMatchObject([{ kind: 9, holds: { column: "Category", gives: "Meals" } }]);
    const [both, ...more] = on("Fiktiv Software");
    expect([both!.kind, both!.also.map((a) => a.kind), more]).toEqual([9, [9], []]);
    const other = (await (await app.get(`/api/items/${both!.also[0]!.id}`)).json()) as ItemDetail;
    const columns = [both!, other.item as ItemView].map((i) => (i.holds as { column: string }).column);
    expect(columns.sort()).toEqual(["Category", "Tag"]);
  });

  it("lines-to-set: a line that a rule gives a Category, one that none does, about 20 Categories and two tags", async () => {
    const app = await onlyRead("lines-to-set").then(({ get }) => ({ get, post: get }));
    const ruled = await (await lineWithNoCategory(app, "Muster Stadtwerke")).read();
    const free = await (await lineWithNoCategory(app, "Muster Apotheke")).read();
    expect([ruled.rules?.category, free.rules?.category]).toEqual(["Utilities", ""]);
    expect(ruled.choices!.category.choices.length).toBeGreaterThan(15);
    expect(ruled.choices!.tag!.choices).toEqual(["Excursion", "Music Week"]);
  });

  it("lines-to-set: the gate holds a save at its write", async () => {
    const stage = await staged("lines-to-set");
    const line = await lineWithNoCategory(await opened(stage), "Muster Apotheke");
    await stage.gate.hold(1);
    const saving = line.save("Medical");
    await stage.gate.reached;
    expect((await line.read()).line.category).toBe("");
    stage.gate.release();
    expect([(await saving).status, (await line.read()).line.category]).toEqual([200, "Medical"]);
  });

  it("line-changes: a save finds the line with another Category since", async () => {
    const line = await lineWithNoCategory(await opened(await staged("line-changes")), "Muster Apotheke");
    const res = await line.save("House Items");
    expect([res.status, ((await res.json()) as LineRefused).line?.line.category]).toEqual([409, "Medical"]);
  });

  it("line-half-saved: the cell is in and the item isn't, and the same save finishes it", async () => {
    const line = await lineWithNoCategory(await opened(await staged("line-half-saved")), "Muster Apotheke");
    const half = (await (await line.save("Medical")).json()) as LineSaved;
    expect(half.missed).toMatch(/Save it again to finish\.$/);
    expect(await (await line.save("Medical")).json()).toEqual({ saved: true, change: half.change });
  });

  it("receipts-to-file: one that fits its line, one with a tip on it and one that can't be read, each with its picture", async () => {
    const app = await onlyRead("receipts-to-file");
    const { receipts, waiting } = (await (await app.get("/api/scans")).json()) as WaitingReceipts;
    expect([receipts.map((r) => r.group), waiting]).toEqual([["suggested", "suggested", "look"], 0]);
    const pages = receipts.map(async ({ scan }) => {
      const { bank, reason } = (await (await app.get(`/api/scans/${scan}`)).json()) as ScanDetail;
      const line = bank!.lines.find((l) => l.suggested);
      const picture = await app.get(`/api/scans/${scan}/pages/1`);
      return [line?.name ?? reason, line?.receiptSays ?? null, picture.headers.get("content-type")];
    });
    expect(await Promise.all(pages)).toEqual([
      ["Beispiel Drogerie, 08.10.2026, €11.23", null, "image/png"],
      ["Muster Café, 10.10.2026, €21.60", "€19.00", "image/png"],
      ["No text was found on this receipt.", null, "image/png"],
    ]);
  });

  /** The receipts of a scene, and a filing as the screen sends it: the line that is suggested, with its offer's mark. */
  async function receiptsOf(setup: Setup) {
    const app = await opened(await staged(setup));
    const pile = async () => (await (await app.get("/api/scans")).json()) as WaitingReceipts;
    const page = async (scan: string) => (await (await app.get(`/api/scans/${scan}`)).json()) as ScanDetail;
    const suggested = async (scan: string) => (await page(scan)).bank!.lines.find((l) => l.suggested)!;
    const { scan } = (await pile()).receipts[0] ?? { scan: "" };
    const line = scan === "" ? null : await suggested(scan);
    const file = async () => {
      const body = { line: { year: line!.year, key: line!.key }, mark: line!.file!.mark };
      const res = await app.post(`/api/scans/${scan}/file`, body);
      return [res.status, await res.json()] as const;
    };
    return { app, pile, page, scan, suggested, file };
  }

  it("receipts-to-place: one fits two lines, and the other is filed on a line the admin searches for", async () => {
    const { app, pile, page } = await receiptsOf("receipts-to-place");
    const { receipts } = await pile();
    const several = await page(receipts[0]!.scan);
    expect([several.bank!.says, several.bank!.lines.slice(0, 2).map((l) => [l.name, l.suggested])]).toEqual([
      "More than one bank line fits.",
      [
        ["Beispiel Drogerie, 27.10.2026, €15.31", false],
        ["Beispiel Drogerie, 28.10.2026, €15.31", false],
      ],
    ]);

    // The search finds the same two, for the scene that shows them listed once.
    const twins = await app.get(`/api/scans/${receipts[0]!.scan}/bank-lines?q=15.31`);
    const both = (await twins.json()) as FoundBankLines;
    expect(both.lines.map((l) => l.key).sort()).toEqual(
      several
        .bank!.lines.slice(0, 2)
        .map((l) => l.key)
        .sort(),
    );

    const { scan } = receipts[1]!;
    expect((await page(scan)).bank).toEqual({ says: null, lines: [] });
    const of = `/api/scans/${scan}`;
    const { lines } = (await (await app.get(`${of}/bank-lines?q=22.10`)).json()) as FoundBankLines;
    expect(lines.map((l) => [l.name, l.taken])).toEqual([
      ["Mustermarkt, 22.10.2026, €31.15", null],
      ["Amazon, 22.10.2026, €23.87", "It has a receipt already."],
      ["Beispiel Bäckerei, 22.10.2026, €5.90", "It has a receipt already."],
    ]);
    const { year, key } = lines[0]!;
    const asked = await app.get(`${of}/offer?year=${year}&key=${encodeURIComponent(key)}`);
    const { offer } = (await asked.json()) as LineOffer;
    expect(offer).toMatchObject({ reads: { vendor: "Mustermarkt", total: "€31.15" }, needs: { field: "total" } });
    const body = { line: { year, key }, mark: offer!.mark, isTotalRight: true };
    expect((await app.post(`${of}/file`, body)).status).toBe(200);
    expect((await pile()).receipts.map((r) => r.scan)).toEqual([receipts[0]!.scan]);
  });

  it("receipts-two-folders: the pile says so, and a filing goes through (#683)", async () => {
    const { pile, file } = await receiptsOf("receipts-two-folders");
    expect((await pile()).twoFolders).toEqual([
      expect.stringMatching(/^October 2026 has two folders in Google Drive\./),
    ]);
    expect((await file())[0]).toBe(200);
  });

  it("receipts-date-mistyped: the first line's date asks for a look, and the second's year is refused (#683)", async () => {
    const { app, pile } = await receiptsOf("receipts-date-mistyped");
    const [first, second] = (await pile()).receipts;
    const offer = async (scan: string, amount: string) => {
      const { lines } = (await (await app.get(`/api/scans/${scan}/bank-lines?q=${amount}`)).json()) as FoundBankLines;
      const { name, year, key } = lines[0]!;
      const asked = await app.get(`/api/scans/${scan}/offer?year=${year}&key=${encodeURIComponent(key)}`);
      const { offer, why } = (await asked.json()) as LineOffer;
      return [name, offer?.needs?.field ?? null, why];
    };
    expect(await offer(first!.scan, "11.23")).toEqual(["Beispiel Drogerie, 08.09.2026, €11.23", "month", null]);
    expect(await offer(second!.scan, "21.60")).toEqual([
      "Muster Café, 10.10.2025, €21.60",
      null,
      expect.stringMatching(/no open finance sheet for 2025\. Ask support to correct the date\.$/),
    ]);
  });

  it("receipts-old-marks: the first two lines are suggested, each with what the receipt replaces, and one is filed", async () => {
    const { pile, suggested, file } = await receiptsOf("receipts-old-marks");
    const [first, second] = (await pile()).receipts;
    for (const { scan } of [first!, second!])
      expect((await suggested(scan)).file!.replaces).toMatch(
        /The receipt replaces the N\/A and its note in Details\.$/,
      );
    expect((await file())[0]).toBe(200);
  });

  it("receipts-to-file: a filing leaves the pile, and its undo puts it back", async () => {
    const { app, pile, scan, file } = await receiptsOf("receipts-to-file");
    const [status, { change }] = (await file()) as [number, ReceiptFiled];
    expect([status, (await pile()).receipts.map((r) => r.scan)]).toEqual([200, expect.not.arrayContaining([scan])]);
    const undo = `/api/undo/changes/${change}`;
    const { digest, kept } = (await (await app.get(undo)).json()) as UndoPreview;
    expect([kept, (await app.post(undo, { digest })).status]).toEqual([[], 200]);
    expect((await pile()).receipts[0]!.scan).toBe(scan);
  });

  it("receipts-save-fails: the first filing changes nothing, and the next one files it", async () => {
    const { file, pile, scan } = await receiptsOf("receipts-save-fails");
    const [status, body] = await file();
    expect([status, body]).toEqual([
      502,
      { error: expect.stringMatching(/Nothing was changed\.$/), problemId: expect.any(String) },
    ]);
    expect((await pile()).receipts[0]!.scan).toBe(scan);
    expect((await file())[0]).toBe(200);
  });

  it("receipts-half-filed: the receipt is on its line and its item is open, and its page has what finishes it", async () => {
    const { app, file, page, pile, scan } = await receiptsOf("receipts-half-filed");
    const [status, body] = (await file()) as [number, ReceiptNotFiled];
    expect(status).toBe(502);
    expect(body.done).toContain("The receipt is on the bank line.");
    expect(body.left).toEqual(["Its item on the Needs attention tab is still open.", "Do it again to finish."]);
    expect((await pile()).receipts.find((r) => r.scan === scan)?.group).toBe("look");
    const { state, on, finish } = await page(scan);
    expect([state, finish?.differs]).toEqual(["filed", null]);
    const rest = { line: { year: on!.year, key: on!.key }, mark: finish!.mark };
    expect((await app.post(`/api/scans/${scan}/file`, rest)).status).toBe(200);
    expect((await pile()).receipts).toHaveLength(2);
  });

  it("receipts-half-filed: a receipt set aside is in its folder, which the click made, and only its item is open", async () => {
    const { app, page, scan } = await receiptsOf("receipts-half-filed");
    const { mark } = (await page(scan)).aside!;
    const res = await app.post(`/api/scans/${scan}/set-aside`, { reason: "not-a-receipt", mark });
    const { done, left } = (await res.json()) as ReceiptNotFiled;
    expect([res.status, done]).toEqual([502, ['It\'s set aside in the folder "Not business".']]);
    expect(left).toEqual(["Its item on the Needs attention tab is still open.", "Do it again to finish."]);
  });

  it("receipts-line-changes: a filing finds the line with another vendor, and the page then shows it", async () => {
    const { file, scan, suggested } = await receiptsOf("receipts-line-changes");
    const [status, body] = (await file()) as [number, ReceiptNotFiled];
    expect([status, body.offer?.mark]).toEqual([409, (await suggested(scan)).file!.mark]);
    expect((await suggested(scan)).vendor).toBe("Beispiel Drogerie Nord");
  });

  it("receipts-slow-and-missing: the second can't be fetched, and the third is still being read", async () => {
    const { pile, page } = await receiptsOf("receipts-slow-and-missing");
    const { receipts } = await pile();
    const [first, second, third] = await Promise.all(receipts.map((r) => page(r.scan)));
    expect(first!.bank!.lines[0]).toMatchObject({ suggested: true, file: expect.any(Object) });
    expect(second).toMatchObject({ pages: 0, reason: expect.stringMatching(/couldn't be fetched/) });
    expect(third).toMatchObject({ pages: 1, stillReading: true, reason: expect.stringMatching(/taking a long time/) });
  });

  it("receipts-after-a-crash: a filing takes over the stopped run's lock, and says so", async () => {
    const { app, file } = await receiptsOf("receipts-after-a-crash");
    expect(await (await app.get("/api/lock")).json()).toMatchObject({ state: "free" });
    const [status, body] = (await file()) as [number, ReceiptFiled];
    expect([status, body.change]).toEqual([200, expect.any(String)]);
    expect(body.stoppedRun).toMatch(/^The last run \(Mark rows that need no receipt, .+ stopped at .+ is kept\.$/);
  });

  it("receipts-old-month-done: every month is done, and September's two old receipts still wait in their pile (#672)", async () => {
    const { app, pile } = await receiptsOf("receipts-old-month-done");
    const view = (await (await app.get("/api/months")).json()) as MonthsView;
    expect(view.months.map((m) => [m.name, m.state])).toEqual([
      ["October 2026", "done"],
      ["September 2026", "done"],
    ]);
    const page = monthPage(view, "2026-09", pageAtFirst);
    expect(page).toMatchObject({
      finish: {
        big: "Done",
        rest: "2 older receipts have no bank line. They stay in Receipts, and don't hold September 2026 open.",
      },
      loose: [{ name: "Scan from 14.03.2026" }, { name: "Scan from 02.06.2026" }],
    });
    expect((await pile()).receipts.map((r) => r.isOlder)).toEqual([true, true]);
  });

  it("receipts-money-in: the only line of the slip's day is money in, which is asked about before it is filed there", async () => {
    const { app, pile } = await receiptsOf("receipts-money-in");
    const of = `/api/scans/${(await pile()).receipts[0]!.scan}`;
    const { lines } = (await (await app.get(`${of}/bank-lines?q=18.10`)).json()) as FoundBankLines;
    expect(lines).toMatchObject([{ name: "Beispiel Drogerie, 18.10.2026, +€14.27", amount: "+€14.27", taken: null }]);
    const { year, key } = lines[0]!;
    const asked = await app.get(`${of}/offer?year=${year}&key=${encodeURIComponent(key)}`);
    const { offer } = (await asked.json()) as LineOffer;
    expect(offer!.needs).toMatchObject({ field: "money-in" });
    const body = { line: { year, key }, mark: offer!.mark, isTotalRight: true };
    expect((await app.post(`${of}/file`, body)).status).toBe(200);
    expect((await pile()).receipts).toEqual([]);
  });

  it("receipts-none: no receipt waits, and nothing is missing", async () => {
    const { pile } = await receiptsOf("receipts-none");
    expect(await pile()).toEqual({ receipts: [], waiting: 0, missing: null });
  });

  /** The rules as the page lists them, and the chemist's rule given a Category as the page saves it. */
  async function chemistsRule(app: Opened) {
    const rules = async () => {
      const view = (await (await app.get("/api/rules")).json()) as RulesView;
      if (view.state !== "ready") throw new Error(view.message);
      return view;
    };
    const { id, shows } = (await rules()).vendors.find((r) => r.shows.Vendor === "Beispiel Drogerie")!;
    const change = { do: "edit", tab: "Vendors", rule: { id, shows }, fields: { Category: "Medical" } };
    const preview = (await (await app.post("/api/rules/preview", change)).json()) as RulePreview;
    const save = () => app.post("/api/rules/change", { ...change, digest: preview.digest });
    return { rules, preview, save };
  }

  it("new-receipts: three made-up receipts wait in the inbox, on no list until the run brings them in", async () => {
    const app = await opened(await staged("new-receipts"));
    const listed = async () => (await (await app.get("/api/scans")).json()) as WaitingReceipts;
    expect((await listed()).receipts).toEqual([]);
    const { runId } = (await (await app.post("/api/runs", { kind: "bring-in-receipts" })).json()) as { runId: string };
    const done = await (await app.get(`/api/runs/${runId}/events`)).text();
    expect(done).toMatch(/"message":"Finished\. \d+ new receipts came in\. \d+ receipts are on your list, \d+ of them/);
    const suggested = (await listed()).receipts.filter((r) => r.group === "suggested").map((r) => r.what);
    expect(suggested).toEqual(
      expect.arrayContaining([expect.stringContaining("Beispiel Drogerie"), expect.stringContaining("Muster Café")]),
    );
  });

  it("rules-to-change: about 50 vendor rules with nothing wrong, one turned off, and a rule whose lines wait", async () => {
    const stage = await staged("rules-to-change");
    const { rules, preview, save } = await chemistsRule(await opened(stage));
    const { vendors, tags, problems } = await rules();
    expect(vendors.length).toBeGreaterThan(50);
    expect(vendors.filter((r) => !r.on).map((r) => r.turnedOffOn)).toEqual(["01.10.2026"]);
    expect([...vendors, ...tags].flatMap((r) => r.problems).concat(problems)).toEqual([]);
    expect(tags.filter((r) => r.shows["Vendor rule"] !== "")).toHaveLength(2);
    expect(preview.lines).toBeGreaterThan(1);

    await stage.gate.hold(1);
    const saving = save();
    await stage.gate.reached;
    stage.gate.release();
    expect(await (await saving).json()).toMatchObject({ saved: true, filled: preview.lines, notSure: 0 });
  });

  it("rules-to-change: a new rule for the vendor that no rule names fills its one line", async () => {
    const app = await opened(await staged("rules-to-change"));
    const fields = { Vendor: "Muster Apotheke", "Bank text starts with": "MUSTER APOTHEKE", Category: "Medical" };
    const change = { do: "add", tab: "Vendors", fields };
    const preview = await (await app.post("/api/rules/preview", change)).json();
    expect(preview).toMatchObject({ lines: 1, categories: 1 });
  });

  it("rule-changes: a save finds the rule with another Category since", async () => {
    const { save } = await chemistsRule(await opened(await staged("rule-changes")));
    const res = await save();
    expect([res.status, ((await res.json()) as RuleRefused).rule?.shows]).toMatchObject([
      409,
      { Category: "House Items" },
    ]);
  });

  it("rule-half-filled: the rule is in and its lines aren't known, and the same save finishes them", async () => {
    const { preview, save } = await chemistsRule(await opened(await staged("rule-half-filled")));
    const half = (await (await save()).json()) as RuleSaved;
    expect([half.filled, half.notSure]).toEqual([0, preview.lines]);
    expect(await (await save()).json()).toMatchObject({ filled: preview.lines, notSure: 0, change: half.change });
  });

  it("rules-to-fix: two vendor rules have an error", async () => {
    const { rules } = await chemistsRule(await opened(await staged("rules-to-fix")));
    const wrong = (await rules()).vendors.filter((r) => r.problems.some((p) => p.level === "error"));
    expect(wrong.map((r) => r.shows.Vendor)).toEqual(["Beispiel Bäckerei", "Beispielbahn"]);
  });

  it("items-unreadable: every line is finished, and the months can't be called done", async () => {
    const view = (await (await (await onlyRead("items-unreadable")).get("/api/months")).json()) as MonthsView;
    expect([view.items.unread, view.items.open]).toEqual([true, []]);
    expect(view.months.every((m) => m.done === m.bankLines)).toBe(true);
  });

  it("months-read-once: the months can be read once, and not again", async () => {
    const app = await opened(await staged("months-read-once"));
    expect([(await app.get("/api/months")).status, (await app.get("/api/months")).status]).toEqual([200, 502]);
  });

  it("both-years: the months of two sheets, newest first, and the tiles of the new year", async () => {
    const { months, year } = await monthStates("both-years");
    expect(months.map(([name]) => name)).toEqual(["January 2027", "December 2026", "October 2026", "September 2026"]);
    expect(year).toMatchObject({ scope: "2027 so far", waiting: 1 });
    // December's cash is spent on both sides of New Year, and what is left is said once (#633).
    expect(months.map(([, , , notes]) => notes)).toEqual([
      ["Cash unaccounted: €60.00."],
      ["Cash unaccounted: €20.00."],
      [],
      [],
    ]);
  });

  it.each([
    ["receipts-cash", "Cash unaccounted: €63.70.", 1],
    ["cash-over", "Cash receipts are €12.30 more than the cash withdrawn.", 0],
    ["cash-no-receipt", "1 cash payment has no receipt.", 1],
  ] as const)("%s: September's cash says %s", async (setup, says, withoutReceipt) => {
    const view = (await (await (await onlyRead(setup)).get("/api/months")).json()) as MonthsView;
    const [september, ...others] = view.items.open.filter((i) => i.cash !== null);
    expect(others).toEqual([]);
    expect([september!.what, september!.says[0]]).toEqual(["Cash, September 2026", says]);
    expect(september!.cash!.withoutReceipt).toHaveLength(withoutReceipt);
  });

  it.each([
    ["receipts-cash", ["October 2026: Balanced", "September 2026: Needs You"]],
    [
      "both-years",
      ["January 2027: Waiting", "December 2026: Needs You", "October 2026: Balanced", "September 2026: Balanced"],
    ],
  ] as const)("%s: the Cash page has every month with cash, newest first", async (setup, says) => {
    const view = (await (await (await onlyRead(setup)).get("/api/months")).json()) as MonthsView;
    expect(cashPage(view, null).rows.map((row) => `${row.name}: ${row.state.label}`)).toEqual(says);
  });

  it("cash-waiting: one withdrawal is ready to add, one has no card fee and one may be on the Cash tab already", async () => {
    const waiting = (await (await (await onlyRead("cash-waiting")).get("/api/cash/withdrawals")).json()) as CashWaiting;
    const lines = waiting.state === "ready" ? waiting.lines : [];
    expect(lines.map((l) => [l.date, l.split?.fee ?? null, l.mayBe?.date ?? null])).toEqual([
      ["07.10.2026", "€4.40", null],
      ["14.10.2026", null, null],
      ["21.10.2026", "€4.40", "19.10.2026"],
    ]);
  });

  it("receipts-cash: the receipt paid in cash is in the pile that its link opens", async () => {
    const app = await opened(await staged("receipts-cash"));
    const { cash } = (await (await app.get("/api/months")).json()) as MonthsView;
    const { receipts } = (await (await app.get("/api/scans")).json()) as WaitingReceipts;
    expect(cash.receipts.map((r) => r.what)).toEqual(["Beispiel Kiosk, 12.10.2026, €8.40"]);
    expect(receipts.map((r) => r.scan)).toContain(cash.receipts[0]!.scan);
  });

  it.each([
    ["receipts-cash-new", "Files to: Cash, Beispiel Bäckerei, 12.10.2026, €8.88.", null],
    ["receipts-cash-there", "Files to the Cash line already there: BEISPIEL BÄCKEREI, 12.10.2026, €8.88.", null],
    ["receipts-cash-choice", "Files to the Cash line already there: Bäckerei am Musterplatz, 12.10.2026, €8.88.", null],
    ["receipts-cash-another", "Files to: Cash, Beispiel Bäckerei, 12.10.2026, €8.88.", null],
    ["receipts-cash-copy", undefined, expect.stringMatching(/^This looks like a copy of a cash receipt already/)],
  ] as const)("%s: what filing the first of its two cash receipts would do", async (setup, says, why) => {
    const app = await opened(await staged(setup));
    const { receipts } = (await (await app.get("/api/scans")).json()) as WaitingReceipts;
    expect(receipts).toHaveLength(2);
    const { paidInCash, fields } = (await (await app.get(`/api/scans/${receipts[0]!.scan}`)).json()) as ScanDetail;
    expect(paidInCash).toBe(true);
    const { vendor, total, date } = fields!;
    const body = { vendor, total, date, whatFor: "", category: null };
    const res = await app.post(`/api/scans/${receipts[0]!.scan}/cash/preview`, body);
    const { plan, why: refused } = (await res.json()) as CashPreview;
    expect([plan?.places[0]?.says, refused]).toEqual([says, why]);
    expect(plan?.places.length).toBe(says === undefined ? undefined : setup === "receipts-cash-choice" ? 3 : 1);
  });

  it("no-open-year: the run panel says so, and no months show", async () => {
    const { panel, months } = await screenOnLoad("no-open-year");
    expect(panel.notice).toMatch(/The Finance sheets tab has no open year\. Call support\.$/);
    expect(panel.start.disabled).toBe(true);
    expect(months).toMatch(/^The app can't tell which finance sheets to read /);
  });

  it("forms-to-make: a payment by card, one the bank doesn't know and one over the limit, and a form filed and undone", async () => {
    const app = await opened(await staged("forms-to-make"));
    const { months } = (await (await app.get("/api/months")).json()) as MonthsView;
    const named = (vendor: string) =>
      months[0]!.lines.find((l) => l.vendor.startsWith(vendor) && l.receipt.kind === "none")!.key!;
    const lines = ["Muster Café", "Musterstadt", "Fiktiv Klavierbau"].map((v) => ({ year: 2026, key: named(v) }));
    const { forms } = (await (await app.post("/api/forms/prepare", { lines })).json()) as PreparedForms;
    expect(forms.map(({ card, why }) => (card === null ? why : card.paidBy))).toEqual([
      "card",
      null,
      expect.stringMatching(/ limit for a Missing Receipt Form/),
    ]);
    // The import record has the first, and nothing has the second.
    expect(forms.slice(0, 2).map(({ card }) => card!.asksPayment !== null)).toEqual([false, true]);

    const typed = { line: lines[0], items: "Coffee", purpose: "Kaffee ☕", mark: forms[0]!.card!.mark };
    const refused = await app.post("/api/forms/approve", typed);
    expect([refused.status, ((await refused.json()) as FormNotFiled).field]).toEqual([422, "purpose"]);
    const filed = await app.post("/api/forms/approve", { ...typed, purpose: "Meeting" });
    expect(filed.status).toBe(200);
    const undo = `/api/undo/changes/${((await filed.json()) as FormFiled).change}`;
    const { digest, kept } = (await (await app.get(undo)).json()) as UndoPreview;
    expect([kept, (await app.post(undo, { digest })).status]).toEqual([[], 200]);
  });

  it("forms-old-mark: the card says that the form replaces the N/A, and the form is filed", async () => {
    const app = await opened(await staged("forms-old-mark"));
    const { months } = (await (await app.get("/api/months")).json()) as MonthsView;
    const market = months[0]!.lines.find((l) => l.vendor === "Mustermarkt" && l.date === "22.10.2026")!;
    const line = { year: 2026, key: market.key! };
    const { forms } = (await (await app.post("/api/forms/prepare", { lines: [line] })).json()) as PreparedForms;
    const { says, mark } = forms[0]!.card!;
    expect(says).toEqual([expect.stringMatching(/The form replaces the N\/A and its note in Details\.$/)]);
    const filed = await app.post("/api/forms/approve", { line, items: "Fruit", purpose: "Breakfast", mark });
    expect([filed.status, ((await filed.json()) as FormFiled).warnings]).toEqual([200, []]);
  });

  it("no-year-folder: the months show all the same, so what is missing is only the import's to say", async () => {
    expect((await screenOnLoad("no-year-folder")).months).toMatch(/^Each month's bank lines/);
  });

  /** The Bank Import screen's view of the app's run, found on load and read to where it is. */
  async function importOnLoad(setup: Setup) {
    const app = await opened(await staged(setup));
    const run = (await (await app.get("/api/runs/current")).json()) as RunView;
    return panelView(panelReducer(initialPanel, { type: "current", run }), { of: "import" });
  }

  it("import-going: the bank's next file is being imported, and stands in its last step", async () => {
    const view = await importOnLoad("import-going");
    expect(view.progress).toEqual({ text: "Step 3 of 3: Marking rows that need no receipt", share: 2 / 3 });
  });

  it("import-ended: its two rows are in, and one is marked", async () => {
    const { outcome, result } = await importOnLoad("import-ended");
    expect([outcome, result]).toEqual([
      "finished",
      "Imported 2 rows into November. The bank file is kept in Bank statements. Marked 1 row as needing no receipt.",
    ]);
  });

  it("import-kept: a file with nothing new is only kept", async () => {
    const { outcome, result } = await importOnLoad("import-kept");
    expect([outcome, result]).toEqual(["finished", "The bank file is kept in Bank statements. It had no new rows."]);
  });

  it.each([
    ["import-stopped", false],
    ["import-never-landed", true],
  ] as const)("%s: the import stopped, and there is one to finish (#585)", async (setup, importAgain) => {
    const app = await opened(await staged(setup));
    const finish = (await (await app.get("/api/import/unfinished")).json()) as FinishPreview;
    expect(finish).toMatchObject({ state: "ready", imports: [{ months: [{ rows: 2, importAgain }] }] });
  });

  it("import-unmarked: its rows are in, and the mark couldn't be made", async () => {
    const { outcome, result, stuck } = await importOnLoad("import-unmarked");
    expect([outcome, stuck?.under]).toEqual(["failed", "result"]);
    expect(result).toContain("The rows were added, but the ones that need no receipt may not all be marked.");
  });

  /** The scene's app, given the scene's file for its preview, and what Import then sends. */
  async function fileChosen(name: string) {
    const scene = SCENES.find((s) => s.name === name)!;
    const step = scene.steps.find((s) => s.do === "giveFile")!;
    const stage = await staged(scene.setup);
    const file = step.file(stage.demo);
    const { get, postForm } = await opened(stage);
    const send = (path: string, digest?: string) => {
      const form = new FormData();
      form.set("file", new File([new Uint8Array(file.bytes)], file.name, { type: file.type }));
      if (digest !== undefined) form.set("digest", digest);
      return postForm(path, form);
    };
    const shown = (await (await send("/api/import/preview")).json()) as ImportPreview;
    if (shown.state !== "ready") throw new Error(shown.message);
    return { get, shown, clickImport: () => send("/api/import", shown.digest) };
  }

  it("bank-import-signed-out: the click on Import is refused with how to sign in again", async () => {
    const { get, clickImport } = await fileChosen("bank-import-signed-out");
    const res = await clickImport();
    const { error, problemId } = (await res.json()) as Refused;
    expect([res.status, error]).toEqual([502, PROBLEM_WORDS["google-signed-out"].stuck]);
    const stuck = await (await get(`/api/problems/${problemId}`)).json();
    expect(stuck).toMatchObject({ title: "Import the bank file didn't start", stuck: error });
  });

  it("bank-import-stops-meanwhile: another Mac's import stops at the click, and there is one to finish (#718)", async () => {
    const { get, shown, clickImport } = await fileChosen("bank-import-stops-meanwhile");
    expect(shown.counts.new).toBe(6);
    const res = await clickImport();
    expect([res.status, await res.json()]).toMatchObject([409, { preview: { kind: "earlier-import-unfinished" } }]);
    const finish = (await (await get("/api/import/unfinished")).json()) as FinishPreview;
    expect(finish).toMatchObject({ state: "ready", imports: [{ months: [{ rows: 2, importAgain: false }] }] });
  });

  it.each([
    [
      "bank-import-both-years",
      "Imported 3 rows into December 2026 and January 2027. The bank file is kept in Bank statements. Marked 2 rows as needing no receipt.",
    ],
    [
      "bank-import-next-year-fails",
      "Step 4 of 5 failed: The rows for 2026 are in the finance sheet. It isn't known whether the rows for 2027 were added. Choose the file again: the app then shows Finish the Last Import, a new preview, or why you need support.",
    ],
  ])("%s: the scene's file has lines of both years, and the import ends as it shows", async (name, says) => {
    const { get, shown, clickImport } = await fileChosen(name);
    expect([shown.counts.new, shown.monthsInWords]).toEqual([3, "December 2026 and January 2027"]);
    expect((await clickImport()).status).toBe(202);
    const run = async () => (await (await get("/api/runs/current")).json()) as RunView;
    await vi.waitFor(async () => expect((await run()).state).toBe("done"));
    expect((await run()).message).toBe(says);
  });

  /** The update notice the screens show on load, from GET /api/about (#78, 78c). */
  async function noticeOnLoad(setup: Setup) {
    const app = await onlyRead(setup);
    const about = (await (await app.get("/api/about")).json()) as AboutView;
    return lifetimeView(lifetimeReducer(initialLifetime, { type: "about", about })).notice;
  }

  it("updated: the notice says what two made-up releases fixed, each under its version (#78, 78c)", async () => {
    const notice = await noticeOnLoad("updated");
    expect(notice?.text).toBe(`Updated to ${VERSION}. What was fixed:`);
    expect(notice?.releases.map((r) => [r.heading, r.notes.length])).toEqual([
      [VERSION, 2],
      ["0.0.9", 1],
    ]);
  });

  it("update-unreachable: the check failed, and no notice comes (#701)", async () => {
    const app = await onlyRead("update-unreachable");
    expect(await (await app.get("/api/about")).json()).toMatchObject({ update: null, unreachable: true });
    expect(await noticeOnLoad("update-unreachable")).toBeNull();
  });

  it.each(["update-checks-fail", "update-not-installed"] as const)(
    "%s: a line in Settings, and still no notice on Months (#701)",
    async (setup) => {
      const app = await onlyRead(setup);
      const about = (await (await app.get("/api/about")).json()) as AboutView;
      const view = lifetimeView(lifetimeReducer(initialLifetime, { type: "about", about }));
      expect([view.notice, view.updateFailed]).toEqual([null, expect.stringContaining("support.")]);
    },
  );

  it("first-run: Sign In to Google, and nothing else answers yet (#78, 78d)", async () => {
    const { setup } = await screenOnLoad("first-run");
    expect(setup?.split("\n")[0]).toBe("Sign In to Google");
    const app = await onlyRead("first-run");
    expect([(await app.get("/api/months")).status, (await app.get("/api/lock")).status]).toEqual([409, 409]);
  });

  it("first-run-wrong-account: the pick names an account that finds none, and one sign-in later another that does", async () => {
    const app = await opened(await staged("first-run-wrong-account"));
    expect(await setupOnLoad(app)).toContain("Signed in to Google as someone@example.com.");
    await app.post("/api/setup/google/another", {});
    await app.post("/api/setup/google", {});
    await expect.poll(() => setupOnLoad(app), { timeout: 5000 }).toContain("Folder: Finance tool (test copy)");
    expect(await setupOnLoad(app)).toContain("Signed in to Google as admin@example.org.");
  });

  it("first-run-permission-missing: the first sign-in isn't used, and the second is", async () => {
    const app = await opened(await staged("first-run-permission-missing"));
    for (const words of ["Google didn't give the app everything it needs.", "Pick the Tool Spreadsheet"]) {
      await app.post("/api/setup/google", {});
      await expect.poll(() => setupOnLoad(app), { timeout: 5000 }).toContain(words);
    }
  });

  it("first-run-signed-out: the list isn't read, and a sign-in from Use Another Account reads it", async () => {
    const app = await opened(await staged("first-run-signed-out"));
    expect((await app.get("/api/setup/tool-spreadsheets")).status).toBe(502);
    await app.post("/api/setup/google/another", {});
    await app.post("/api/setup/google", {});
    await expect.poll(() => setupOnLoad(app), { timeout: 5000 }).toContain("Pick the Tool Spreadsheet");
    expect((await app.get("/api/setup/tool-spreadsheets")).status).toBe(200);
  });

  it("first-run-finance-shut: the pick is refused for the finance sheet, and nothing is picked", async () => {
    const app = await opened(await staged("first-run-finance-shut"));
    const res = await app.post("/api/setup/tool-spreadsheet", { id: (await toolChoice(app)).id });
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([
      422,
      expect.stringMatching(/^This Google account can't open the program's finance sheet/),
    ]);
    expect(await setupOnLoad(app)).toContain("Pick the Tool Spreadsheet");
  });

  it.each([
    ["installed", 200],
    ["installed-held", 409],
  ] as const)(
    "%s: the months show, and support's change of the tool spreadsheet is answered %i",
    async (setup, status) => {
      const app = await opened(await staged(setup));
      expect(await setupOnLoad(app)).toBeNull();
      expect((await app.get("/api/months")).status).toBe(200);
      expect((await app.post("/api/setup/tool-spreadsheet/change", {})).status).toBe(status);
    },
  );

  it("first-run-amazon: the pick lists production's first, preselected, then the demo's test copy, marked (Q8 (a))", async () => {
    const app = await onlyRead("first-run-amazon");
    const { choices } = (await (await app.get("/api/setup/tool-spreadsheets")).json()) as ToolSpreadsheetList;
    expect(choices.map((c) => [c.name, c.testCopy, c.preselected])).toEqual([
      ["Finance tool – settings and state", false, true],
      ["Finance tool (test copy) – settings and state", true, false],
    ]);
  });

  it("first-run-settings-error: picking the demo's tool spreadsheet is refused, naming Signer", async () => {
    const stage = await staged("first-run-settings-error");
    const app = await opened(stage);
    const res = await app.post("/api/setup/tool-spreadsheet", { id: (await toolChoice(app)).id });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toMatch(/^.*Ask support to fix: .*Signer/);
  });

  it("first-run-amazon: the pick offers Amazon, and Later leads to the months on the test copy", async () => {
    const app = await opened(await staged("first-run-amazon"));
    const picked = await app.post("/api/setup/tool-spreadsheet", { id: (await toolChoice(app)).id });
    expect(await picked.json()).toEqual({ step: "amazon", store: "www.amazon.de" });
    expect(await (await app.post("/api/setup/amazon", { signIn: false })).json()).toEqual({ step: "ready" });
    expect(((await (await app.get("/api/months")).json()) as MonthsView).sheet).toBe("test copy");
  });

  it("first-run-offline: Couldn't Reach Google", async () => {
    expect((await screenOnLoad("first-run-offline")).setup?.split("\n")[0]).toBe("Couldn't Reach Google");
  });

  /** The Runs screen once GET /api/log answered, through its view model. */
  async function runsOnLoad(setup: Setup) {
    const res = await (await opened(await staged(setup))).get("/api/log");
    const asked = runsReducer(initialRuns, { type: "read-sent", read: 1 });
    return runsView(
      runsReducer(
        asked,
        res.status === 200
          ? { type: "read-shown", read: 1, view: (await res.json()) as LogView }
          : { type: "read-failed", read: 1, message: ((await res.json()) as { error: string }).error },
      ),
    );
  }

  it("stopped-run: the last run is the app's own, stopped, with four of its six rows in a group", async () => {
    const { last } = await runsOnLoad("stopped-run");
    expect(last).toMatchObject({
      what: "Mark rows that need no receipt",
      tags: ["Stopped"],
      result: { text: "Stopped before the end. What it did is kept." },
    });
    expect(last!.rows.map((r) => r.kind)).toEqual(["change", "change", "more"]);
  });

  it("undone-change: the newest run is an undo, the last run's first change is Undone and its second Undo Unfinished", async () => {
    const { last, history } = await runsOnLoad("undone-change");
    expect(history[0]!.tags).toEqual(["Undo"]);
    expect(last!.rows[0]).toMatchObject({ undone: { tag: "Undone" } });
    expect(last!.rows[1]).toMatchObject({ undone: { tag: "Undo Unfinished" } });
  });

  it.each([
    ["last-run-marks", "Undo 8 Changes", []],
    ["last-run-edited", "Undo 7 Changes", ["Changed by hand in the sheet since the run"]],
  ] as const)("%s: the last run marked eight rows, and its undo offers %s", async (setup, confirm, kept) => {
    const app = await opened(await staged(setup));
    const preview = (await (await app.get("/api/undo/last-run")).json()) as UndoPreview;
    expect(preview.entry).toMatchObject({ what: "Mark rows that need no receipt", ended: "Marked 8 rows" });
    expect([preview.confirm, preview.kept.map((k) => k.because)]).toEqual([confirm, kept]);
  });

  it("undo-breaks-off: one change's undo fails after its first row in the log, and then can be finished", async () => {
    const app = await opened(await staged("undo-breaks-off"));
    const last = async () => ((await (await app.get("/api/log")).json()) as Extract<LogView, { state: "ready" }>).last!;
    const first = (await last()).lines[0] as LogChangeView;
    const undo = async () => {
      const path = `/api/undo/changes/${first.id}`;
      const { digest } = (await (await app.get(path)).json()) as UndoPreview;
      return app.post(path, { digest });
    };
    expect((await undo()).status).toBe(502);
    expect((await last()).lines[0]).toMatchObject({ undoUnfinished: true });
    expect((await undo()).status).toBe(200);
  });

  it("filed-then-moved: undoing the filing leaves its two pages and says so, and the way back it names works (#737)", async () => {
    const app = await opened(await staged("filed-then-moved"));
    const log = (await (await app.get("/api/log")).json()) as Extract<LogView, { state: "ready" }>;
    const [run, click] = log.entries;
    const undo = async (id: string): Promise<[UndoPreview, UndoDone]> => {
      const path = `/api/undo/changes/${id}-1`;
      const preview = (await (await app.get(path)).json()) as UndoPreview;
      return [preview, (await (await app.post(path, { digest: preview.digest })).json()) as UndoDone];
    };
    const [before, after] = await undo(click!.id);
    expect(before.kept).toEqual([]);
    expect(before.undo[0]!.what).toMatch(/^Changed Receipt for Beispiel Drogerie/);
    expect(before.undo[0]!.effect).toMatch(/^Moves .*\(1\)\.pdf to Duplicates, clears Receipt$/);
    expect(before.left).toEqual([
      {
        what: expect.stringMatching(/\(2\)\.pdf and .*\(3\)\.pdf, in /),
        how: expect.stringMatching(/^Undo this first\. Then, to move them back to .*: Moved Beispiel Drogerie/),
      },
    ]);
    expect(after.left![0]!.how).toMatch(/^To move them back to /);
    const [way, back] = await undo(run!.id);
    expect(way.undo[0]!.effect).toMatch(/^Moves .*\(2\)\.pdf back, moves .*\(3\)\.pdf back$/);
    expect([back.summary, back.kept, back.missed, back.left]).toEqual(["Undid 1 change", [], [], undefined]);
  });

  it("finished-demo: the last run labelled emails, so on the test copy there is nothing to undo", async () => {
    const app = await onlyRead("finished-demo");
    const preview = (await (await app.get("/api/undo/last-run")).json()) as UndoPreview;
    expect([preview.confirm, preview.kept.length]).toEqual([null, 2]);
  });

  it("no-log: no runs yet, and no log to open", async () => {
    const view = await runsOnLoad("no-log");
    expect([view.empty, view.problem, view.logUrl]).toEqual([expect.stringMatching(/^No runs yet\./), null, null]);
  });

  it("log-unreadable: the log can't be read, and the months still can", async () => {
    expect((await runsOnLoad("log-unreadable")).problem?.message).toMatch(/^Couldn't read the log\./);
    expect((await screenOnLoad("log-unreadable")).months).toMatch(/^Each month's bank lines/);
  });

  it("run-fails: Start's run marks the first month's rows, then can't reach Google for the second", async () => {
    const app = await opened(await staged("run-fails"));
    const { runId } = (await (await app.post("/api/runs", { kind: "mark-no-receipt" })).json()) as { runId: string };
    await (await app.get(`/api/runs/${runId}/events`)).text();
    const run = (await (await app.get("/api/runs/current")).json()) as RunView;
    expect(run).toMatchObject({ outcome: "failed", step: { n: 2, of: 2 } });
    expect(await (await app.get(`/api/problems/${run.problemId}`)).json()).toMatchObject({
      stuck: "The app couldn't reach Google.",
      kept: expect.stringMatching(/^What the run did is kept: marked [1-9]/),
    });
    // The months can still be read.
    expect((await app.get("/api/months")).status).toBe(200);
  });

  it("run-fails: a report is saved in Google Drive, and there would be Send Again for one that wasn't", async () => {
    const app = await opened(await staged("run-fails"));
    const preview = await app.post("/api/problems/report/preview", { problemId: null, words: "Odd." });
    const { previewId } = (await preview.json()) as ReportPreview;
    const sent = await app.post("/api/problems/report/send", { previewId });
    expect(await sent.json()).toMatchObject({ saved: "drive" });
    expect(await (await app.get("/api/support")).json()).toMatchObject({ unsent: [], sendAgain: true });
  });

  it("drive-unreachable: a report stays on this Mac, with Send Again, while the rest of Google still answers", async () => {
    const app = await opened(await staged("drive-unreachable"));
    const preview = await app.post("/api/problems/report/preview", { problemId: null, words: "Odd." });
    const { previewId, reportName } = (await preview.json()) as ReportPreview;
    const sent = await app.post("/api/problems/report/send", { previewId });
    expect(await sent.json()).toMatchObject({ saved: "mac-only", sendAgain: true });
    expect(await (await app.get("/api/support")).json()).toMatchObject({ unsent: [reportName] });
    expect((await app.get("/api/months")).status).toBe(200);
  });

  it("reports-on-this-mac: four reports, newest first, of which the last two can't go to Google Drive", async () => {
    const app = await opened(await staged("reports-on-this-mac"));
    const { unsent, emailOnly } = (await (await app.get("/api/support")).json()) as SupportView;
    expect(unsent.map((name) => name.slice(0, 23))).toEqual([
      "Problem report 20261030",
      "Problem report 20261028",
      "Problem report 20261021",
      "Problem report 20261014",
    ]);
    expect(emailOnly?.map((r) => r.reportName)).toEqual([unsent[3]]);
    const answers = [];
    for (const reportName of unsent)
      answers.push(await (await app.post("/api/problems/report/send-again", { reportName })).json());
    expect(answers).toMatchObject([
      { saved: "drive" },
      { saved: "drive" },
      { saved: "mac-only", sendAgain: false, draft: expect.stringMatching(/^mailto:/) },
      emailOnly![0],
    ]);
  });

  it("connection-drops: Start's run fails, and from then on neither the months nor the lock can be read", async () => {
    const app = await opened(await staged("connection-drops"));
    expect((await app.get("/api/months")).status).toBe(200);
    const { runId } = (await (await app.post("/api/runs", { kind: "mark-no-receipt" })).json()) as { runId: string };
    await (await app.get(`/api/runs/${runId}/events`)).text();
    expect(((await (await app.get("/api/runs/current")).json()) as RunView).message).toBe(
      "Step 2 of 2 failed: The app couldn't reach Google.",
    );
    expect((await app.get("/api/months")).status).toBe(502);
    expect(await (await app.get("/api/lock")).json()).toMatchObject({ state: "unavailable" });
  });

  it("offline: nobody can click Start, and the months can't be read", async () => {
    const { panel, months } = await screenOnLoad("offline");
    expect(panel).toMatchObject({ notice: "The app couldn't reach Google.", start: { disabled: true } });
    expect(panel.unavailable).not.toBeNull();
    expect(months).toMatch(/^Couldn't read the sheet\./);
  });

  it("start-fails: Start is refused, and its answer names the problem", async () => {
    const app = await opened(await staged("start-fails"));
    const res = await app.post("/api/runs", { kind: "mark-no-receipt" });
    const { problemId } = (await res.json()) as Refused;
    expect(res.status).toBe(502);
    expect(await (await app.get(`/api/problems/${problemId}`)).json()).toMatchObject({
      title: "Mark rows that need no receipt didn't start",
    });
  });

  it("amazon-unexpected: Sign In to Amazon lands on a page the app doesn't know", async () => {
    const app = await opened(await staged("amazon-unexpected"));
    expect(await (await app.get("/api/amazon")).json()).toMatchObject({ state: "signed-out" });
    const view = (await (await app.post("/api/amazon/sign-in", {})).json()) as AmazonView;
    expect(amazonPanelView(amazonPanelReducer(initialAmazonPanel, { type: "view", view })).problemId).not.toBeNull();
  });

  it("log-drops: the log is read once, and once a setting is fixed a run's changes can't be", async () => {
    const app = await opened(await staged("log-drops"));
    const { entries } = (await (await app.get("/api/log")).json()) as Extract<LogView, { state: "ready" }>;
    const res = await app.get(`/api/log/runs/${entries[0]!.id}`);
    const { problemId } = (await res.json()) as Refused;
    expect([res.status, problemId]).toEqual([502, expect.any(String)]);
  });

  it.each([
    ["amazon-window-fails", "signed-out", 502, "The Amazon window didn't open."],
    ["amazon-window-in-use", "unchecked", 409, "The Amazon window from before is still open."],
    ["amazon-unreachable", "signed-out", 502, "The Amazon window closed because the app couldn't reach Amazon."],
  ] as const)(
    "%s: %s, then Sign In to Amazon is refused and names its problem",
    async (setup, state, status, sentence) => {
      const app = await opened(await staged(setup));
      expect(await (await app.get("/api/amazon")).json()).toMatchObject({ state });
      const res = await app.post("/api/amazon/sign-in", {});
      const { error, problemId } = (await res.json()) as Refused;
      expect([res.status, error.startsWith(sentence), problemId]).toEqual([status, true, expect.any(String)]);
    },
  );

  it("no-support-email: the app knows no address for support, and a sent report has no draft", async () => {
    const app = await opened(await staged("no-support-email"));
    expect(await (await app.get("/api/support")).json()).toMatchObject({ email: null });
    const preview = await app.post("/api/problems/report/preview", { problemId: null, words: "Odd." });
    const { previewId } = (await preview.json()) as ReportPreview;
    const sent = await app.post("/api/problems/report/send", { previewId });
    expect(await sent.json()).toMatchObject({ saved: "drive", draft: null });
  });

  it("long-settings: three settings with long values, and nothing to fix", async () => {
    const view = (await (await (await onlyRead("long-settings")).get("/api/settings")).json()) as SettingsView;
    expect([view.toFix, view.problem]).toEqual([[], null]);
    const long = view.settings.filter(({ value }) => value.kind === "text" && value.text.length > 80);
    expect(long.map((s) => s.name)).toEqual(["Legal name", "Email label", "Attendee terms"]);
  });

  it("every other setup: no update notice (#78, 78c)", async () => {
    expect(await noticeOnLoad("finished-demo")).toBeNull();
  });

  it("Quit is refused while the app's run is held, then accepted, and the scene's server stops nothing (#78, 78c)", async () => {
    const stage = await staged("finished-demo");
    const app = await opened(stage);
    await stage.gate.hold(1);
    expect((await app.post("/api/runs", { kind: "mark-no-receipt" })).status).toBe(202);
    await stage.gate.reached;
    const refused = await app.post("/api/quit");
    expect([refused.status, await refused.json()]).toEqual([409, { error: QUIT_WHILE_RUNNING }]);
    stage.gate.release();
    await vi.waitFor(async () =>
      expect(((await (await app.get("/api/runs/current")).json()) as RunView).state).toBe("done"),
    );
    expect((await app.post("/api/quit")).status).toBe(202);
    await vi.waitFor(() => expect(stage.log).toContain("The app would stop here (quit); the scene's server stays up."));
    expect((await app.get("/api/about")).status).toBe(200);
  });

  it.each(SCENES.map((s) => [s.name, s] as const))(
    "%s waits first for text the server gives it",
    async (_name, scene) => {
      const { panel, months, setup } = await screenOnLoad(scene.setup);
      const first = scene.steps.find((s) => s.do === "expectText");
      const shown = setup ?? [panel.banner, panel.notice, months].filter((t) => t !== null).join("\n");
      expect(first?.do === "expectText" && shown.includes(first.text)).toBe(true);
    },
  );
});

/** A feature's scenes, as src/sandbox/shots/scenes/ exports them. */
function isSceneList(v: unknown): v is Scene[] {
  return Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === "object" && s !== null && "steps" in s);
}

/** A route module: a feature's routes, as src/app/server/routes/ exports them. */
function isRouteModule(v: unknown): v is RouteModule {
  return typeof v === "object" && v !== null && "name" in v && "mount" in v && typeof v.mount === "function";
}

// The app the scenes open mounts its routes from one list (src/app/server/routes.ts). These pin what it answers.
describe("the scenes' app", WHOLE_CYCLE, () => {
  it("has each route once, with the handlers it had before the routes were split by feature", async () => {
    const { app } = await stageOf("finished-demo");
    const table = app.routes.map((r) => `${r.method} ${r.path}`);
    expect([...table].sort()).toEqual(
      [
        // The headers, onlyThisMac and identify, then the idle stop's count of requests (#78, 78c), then the program
        // from Settings on every /api/* request.
        "ALL /*",
        "ALL /*",
        "ALL /*",
        "ALL /*",
        "ALL /api/*",
        // About, its Dismiss and Quit (#78, 78c).
        "GET /api/about",
        "POST /api/about/dismiss",
        "POST /api/quit",
        // First run (#78, 78d): a scene's app is npm run app's shape, so setup answers ready and holds nothing back.
        "GET /api/setup",
        "POST /api/setup/*",
        // The Settings page.
        "GET /api/settings",
        // The stuck panel and Report a Problem (#77, 77a): Settings problems on every /api/* request, a run gone after a restart,
        // the stuck view, who the admin calls, the report's preview, Send to Support and Send Again.
        "ALL /api/*",
        "ALL /api/runs/:id/events",
        "GET /api/problems/:id",
        "GET /api/support",
        "POST /api/problems/report/preview",
        "POST /api/problems/report/send",
        "POST /api/problems/report/send-again",
        "GET /api/months",
        // A finished year's months.
        "GET /api/years/:year",
        // Opening one of its months for changes, closing it, and what was changed in between.
        "POST /api/months/:key/open",
        "POST /api/months/:key/close",
        "GET /api/months/:key/changes",
        // A month's closed items, and one item.
        "GET /api/items/closed",
        "GET /api/items/:id",
        // The admin's single actions on an item, the only writes outside a run.
        "POST /api/items/:id/label",
        "POST /api/items/:id/dismiss",
        "POST /api/items/:id/reopen",
        // One bank line, with the Categories and tags to choose from.
        "GET /api/lines/:id",
        // Setting its Category and Tag, the other single action.
        "POST /api/lines/:id/category",
        // Missing Receipt Forms: their cards, the PDF, and filing one, a single action.
        "POST /api/forms/prepare",
        "POST /api/forms/preview",
        "POST /api/forms/approve",
        // The vendor rule that a save may be worth: counting its lines again, taking it, and stopping offers.
        "POST /api/lines/:id/offer",
        "POST /api/offers/:id/preview",
        "POST /api/offers/:id/take",
        "POST /api/offers/:id/stop",
        // Cash withdrawals that aren't on the Cash tab, and adding them, which is refused while the app has no card for it.
        "GET /api/cash/withdrawals",
        "POST /api/cash/withdrawals",
        "GET /api/lock",
        "GET /api/runs/current",
        // settingsReady, noOtherRun and Start.
        "POST /api/runs",
        "POST /api/runs",
        "POST /api/runs",
        "POST /api/runs/:id/stop",
        "GET /api/runs/:id/events",
        // The log's runs and single changes, and one entry's changes.
        "GET /api/log",
        "GET /api/log/runs/:id",
        // Undo: two previews, then settingsReady, noOtherRun and Undo Last Run, and undoing one change.
        "GET /api/undo/last-run",
        "GET /api/undo/changes/:id",
        "POST /api/undo/last-run",
        "POST /api/undo/last-run",
        "POST /api/undo/last-run",
        "POST /api/undo/changes/:id",
        // The vendor, credit and tag rules, what a change to one would fill, and making it.
        "GET /api/rules",
        "POST /api/rules/preview",
        "POST /api/rules/change",
        // What importing a bank export would do: the size limit, then the preview.
        "POST /api/import/preview",
        "POST /api/import/preview",
        // Importing it: settingsReady, noOtherRun, the size limit, and the start.
        "POST /api/import",
        "POST /api/import",
        "POST /api/import",
        "POST /api/import",
        // Finishing one that stopped: what that would do, then settingsReady, noOtherRun and the start.
        "GET /api/import/unfinished",
        "POST /api/import/finish",
        "POST /api/import/finish",
        "POST /api/import/finish",
        "GET /api/amazon",
        "POST /api/amazon/sign-in",
        "POST /api/amazon/sign-in/cancel",
        // Claude's sign-in on this Mac, then Check Again: noOtherRun and the check.
        "GET /api/claude/status",
        "POST /api/claude/check",
        "POST /api/claude/check",
        // The PWA layer's web manifest (#78, 78c).
        "GET /manifest.webmanifest",
        "ALL /api/*",
        "GET /*",
      ].sort(),
    );
  });

  it.each(listings(ROUTES_DIR))(
    "mounts every route module in src/app/server/routes/ from the list, each once, with the folder's listing %s",
    async (_how, listing) => {
      const routeModules = (await exportsOf(ROUTES_DIR, listing)).filter(isRouteModule);
      expect(routeModules.length).toBe(moduleFiles(listing).length);
      expect(ROUTES.map((r) => r.name).sort()).toEqual(routeModules.map((r) => r.name).sort());
      expect(routeModules.every((r) => ROUTES.filter((listed) => listed === r).length === 1)).toBe(true);
      expect(ROUTES[0]?.name).toBe("access");
      expect(ROUTES.at(-1)?.name).toBe("screens");
    },
  );

  it("puts access, the idle stop's count and Settings before every route but About, Quit and setup, and the API's not-found and the screens after them", async () => {
    const { app } = await stageOf("finished-demo");
    const table = app.routes.map((r) => `${r.method} ${r.path}`);
    expect(table.slice(0, 10)).toEqual([
      "ALL /*",
      "ALL /*",
      "ALL /*",
      "ALL /*",
      "GET /api/about",
      "POST /api/about/dismiss",
      "POST /api/quit",
      "GET /api/setup",
      "POST /api/setup/*",
      "ALL /api/*",
    ]);
    expect(table.slice(-2)).toEqual(["ALL /api/*", "GET /*"]);
  });
});
