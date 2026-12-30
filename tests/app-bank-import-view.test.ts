// The Bank Import screen's view model: what each answer of the server puts on screen, when Import can be clicked and what
// it sends, and that a lost answer never reads as "nothing was added". Made-up data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FinishPreview, ImportPreview, ImportRefusalKind, LockView } from "../src/app/api";
import { NOTHING_NEW } from "../src/app/server/import-preview";
import { IMPORT_FAILED } from "../src/app/server/import-run";
import {
  bankImportView,
  endedImport,
  FILE_UNREAD,
  FINISH_UNKNOWN,
  IMPORT_UNKNOWN,
  IMPORT_WORDS,
  KEEP_UNKNOWN,
  type ImportAction,
  importReducer,
  type ImportScreen,
  initialImport,
  ROWS_UNKNOWN,
} from "../src/app/web/bank-import-view";
import {
  FINISH_RUN,
  IMPORT_RUN,
  initialPanel,
  type PanelAction,
  panelReducer,
  panelView,
} from "../src/app/web/run-panel";
import { BANNER_ID } from "../src/app/web/runs-view";

type Ready = Extract<ImportPreview, { state: "ready" }>;
const ROW = {
  date: "05.10.2026",
  month: "October 2026",
  vendor: "Example Shop",
  category: "Supplies",
  amount: "€12.50",
  ruleMatched: true,
  needsNoReceipt: false,
};
const READY: Ready = {
  state: "ready",
  file: "DE…0000_EUR.csv",
  accountLastFour: "0000",
  bookings: { first: "05.10.2026", last: "02.11.2026" },
  counts: { new: 2, alreadyIn: 1500, pending: 0, beforeStart: 0 },
  months: [
    { name: "October 2026", rows: 1, isNew: false },
    { name: "November 2026", rows: 1, isNew: true },
  ],
  monthsInWords: "October and November",
  rows: [ROW, { ...ROW, date: "02.11.2026", month: "November 2026" }],
  nothing: null,
  notes: ["A note."],
  digest: "digest-1",
};
const none = (over: Partial<Ready> = {}): Ready => ({
  ...READY,
  counts: { new: 0, alreadyIn: 3, pending: 0, beforeStart: 0 },
  months: [],
  monthsInWords: "",
  rows: [],
  nothing: NOTHING_NEW,
  ...over,
});

const FREE: PanelAction = { type: "lock", lock: { state: "free" } };
const run = (...actions: PanelAction[]) =>
  panelView([FREE, ...actions].reduce(panelReducer, initialPanel), { of: "import" });
const lock = (view: LockView) => run({ type: "lock", lock: view });
const started: PanelAction = { type: "started", runId: "i1", kind: IMPORT_RUN };
const ended = (outcome: "finished" | "failed", message: string): PanelAction[] => [
  started,
  { type: "event", event: { type: "done", outcome, counts: {}, message } },
];

const after = (...actions: ImportAction[]) => actions.reduce(importReducer, initialImport);
const chosen: ImportAction = { type: "file-sent", n: 1, seen: null };
const shown = (preview: ImportPreview): ImportAction[] => [chosen, { type: "preview-shown", n: 1, preview }];
const viewOf = (actions: ImportAction[], runs = run()) => bankImportView(after(...actions), runs);

/** The screen, which must be the one named. */
function screenAt<At extends ImportScreen["at"]>(
  at: At,
  actions: ImportAction[],
  runs = run(),
): Extract<ImportScreen, { at: At }> {
  const { screen } = viewOf(actions, runs);
  if (screen.at !== at) throw new Error(`The screen is at ${screen.at}`);
  return screen as Extract<ImportScreen, { at: At }>;
}

describe("the preview", () => {
  it("names the file, its dates and its account, and counts in tiles", () => {
    const { file, tiles, notes, confirm } = screenAt("preview", shown(READY));
    expect(file).toEqual({
      name: "DE…0000_EUR.csv",
      dates: "Booked from 05.10.2026 to 02.11.2026",
      account: "Ending 0000, the program's account",
    });
    expect(tiles).toEqual([
      { label: "New Rows", value: "2", note: "" },
      { label: "Imported Before", value: "1,500", note: "Not added again" },
      { label: "Months Touched", value: "2", note: "October and November. New in the sheet: November 2026" },
    ]);
    expect(notes).toEqual(["A note."]);
    expect(confirm).toMatchObject({
      label: "Import 2 Rows",
      disabled: false,
      also: "The import also keeps the file in Bank statements, and marks the rows that need no receipt in October and November, older rows too.",
    });
    expect(viewOf(shown(READY))).toMatchObject({ sends: { digest: "digest-1" }, status: "The preview is ready." });
  });

  it.each<[Ready["cashLines"], string]>([
    [{ withdrawals: [], fees: [], unknown: [], duplicates: [] }, ""],
    [
      { withdrawals: ["20.10.2026, €55.50"], fees: [], unknown: [], duplicates: [] },
      " It adds 1 cash withdrawal to the Cash tab, with no card fee, unless it's there already: 20.10.2026, €55.50.",
    ],
    [
      {
        withdrawals: ["21.10.2026, €55.50", "22.10.2026, €555.00"],
        fees: ["€4.44"],
        unknown: ["20.10.2026, €66.60"],
        duplicates: [],
      },
      " It adds 2 cash withdrawals to the Cash tab, with a card fee of €4.44, unless they're there already: 21.10.2026, €55.50 and 22.10.2026, €555.00. It doesn't add the withdrawal of 20.10.2026, €66.60, because the file doesn't say how much of it was the card fee.",
    ],
    [
      {
        withdrawals: ["21.10.2026, €55.50", "22.10.2026, €77.70", "23.10.2026, €222.00"],
        fees: ["€4.44", "€5.55", "€16.65"],
        unknown: [],
        duplicates: [],
      },
      " It adds 3 cash withdrawals to the Cash tab, with card fees of €4.44, €5.55 and €16.65, unless they're there already: 21.10.2026, €55.50, 22.10.2026, €77.70 and 23.10.2026, €222.00.",
    ],
    [
      { withdrawals: [], fees: [], unknown: ["20.10.2026, €66.60", "21.10.2026, €77.70"], duplicates: [] },
      " It doesn't add the withdrawals of 20.10.2026, €66.60 and 21.10.2026, €77.70, because the file doesn't say how much of them was the card fee.",
    ],
    [
      { withdrawals: [], fees: [], unknown: [], duplicates: ["20.10.2026, €66.60"] },
      " It doesn't add the withdrawal of 20.10.2026, €66.60, because it may be a duplicate.",
    ],
  ])("says before the click which cash withdrawals and card fees go on the Cash tab: %j", (cashLines, says) => {
    const also = (preview: Ready) => screenAt("preview", shown(preview)).confirm.also;
    expect(also({ ...READY, cashLines })).toBe(also(READY) + says);
  });

  it("says which rows have no vendor rule, muted, and which need no receipt", () => {
    const rows = [
      { ...ROW, category: "", ruleMatched: false },
      { ...ROW, category: "" },
      { ...ROW, category: "Bank Fees", needsNoReceipt: true },
      { ...ROW, category: "Other income", ruleMatched: false, amount: "+€5.00" },
    ];
    const screen = screenAt("preview", shown({ ...READY, rows, counts: { ...READY.counts, new: 4 } }));
    expect(screen.rows.map((r) => [r.category.text, r.category.muted, r.note])).toEqual([
      ["No vendor rule", true, null],
      ["No Category", true, null],
      ["Bank Fees", false, "Needs no receipt"],
      ["Other income", false, null],
    ]);
    expect(screen.tiles[0]!.note).toBe("1 with no vendor rule");
  });

  it("is in the singular for one row, and names a file of one day or with nothing booked", () => {
    const one: Ready = { ...READY, counts: { ...READY.counts, new: 1 }, bookings: { first: "a", last: "a" } };
    const screen = screenAt("preview", shown(one));
    expect([screen.confirm.label, screen.file.dates]).toEqual(["Import 1 Row", "Booked on a"]);
    const pending = none({ bookings: null });
    expect(screenAt("nothing", shown(pending)).file.dates).toBe("No row in it is booked yet");
  });

  it("with nothing new says so in the server's words", () => {
    expect(screenAt("nothing", shown(none({ nothing: "Why." }))).says).toBe("Why.");
  });
});

describe("Import", () => {
  it("is unavailable while a run is going, whose banner says why, and the preview stays", () => {
    const { sends, screen } = viewOf(shown(READY), lock({ state: "held", ours: false, banner: "A run is going." }));
    expect(sends).toBeNull();
    expect(screen).toMatchObject({
      at: "preview",
      confirm: { disabled: true, reason: null, describedBy: BANNER_ID },
    });
  });

  it("is unavailable while Settings need fixing, with the reason beside it", () => {
    const { sends, screen } = viewOf(shown(READY), lock({ state: "unavailable", message: "Signer: Fill it in." }));
    expect(sends).toBeNull();
    expect(screen).toMatchObject({
      confirm: { disabled: true, reason: "Import is unavailable. Signer: Fill it in.", describedBy: "import-reason" },
    });
  });

  it("once sent can't be sent again or cancelled, and no other file takes its place", () => {
    const sent = [...shown(READY), { type: "import-sent" } as const];
    expect(viewOf(sent)).toMatchObject({
      sends: null,
      status: "Starting the import...",
      screen: { confirm: { saving: true, disabled: false } },
    });
    const later: ImportAction[] = [{ type: "cancelled" }, { type: "file-sent", n: 2, seen: null }];
    for (const action of later) expect(after(...sent, action)).toEqual(after(...sent));
  });

  it("refused with a new preview shows that one and the server's sentence, and sends its digest next", () => {
    const message = "The sheet changed after the preview. Check the new preview, then import again.";
    const refused = (preview: ImportPreview): ImportAction[] => [
      ...shown(READY),
      { type: "import-sent" },
      { type: "import-refused", message, preview },
    ];
    const changed = refused({ ...READY, digest: "digest-2" });
    expect(screenAt("preview", changed).changed).toBe(message);
    expect(viewOf(changed)).toMatchObject({ sends: { digest: "digest-2" }, status: null });
    // "Import again" is no help with nothing left, or with a file that can't be imported now.
    expect(screenAt("nothing", refused(none({ kept: true }))).changed).toBeNull();
    const cant: ImportPreview = { state: "refused", kind: "no-rows", message: "This file has no rows." };
    expect(screenAt("stuck", refused(cant)).message).toBe("This file has no rows.");
  });

  it("refused without one keeps the preview, says why beside the button, and can be clicked again", () => {
    const refused: ImportAction = { type: "import-refused", message: "A run is going.", problemId: "p1" };
    const actions = [...shown(READY), { type: "import-sent" } as const, refused];
    expect(screenAt("preview", actions).confirm.refused).toMatchObject({ message: "A run is going.", problemId: "p1" });
    expect(viewOf(actions).sends).toEqual({ digest: "digest-1" });
    // The focus stays on the button.
    expect(viewOf(actions).moves).toBe(viewOf(shown(READY)).moves);
  });
});

describe("a file with nothing new", () => {
  const sent = (preview: Ready): ImportAction[] => [...shown(preview), { type: "import-sent" }];

  it("that isn't kept yet can be kept, with its digest", () => {
    const view = viewOf(shown(none({ kept: false })));
    expect(view.screen).toMatchObject({
      says: NOTHING_NEW,
      kept: "The file isn't kept in Bank statements yet.",
      keep: { label: "Keep the File", disabled: false, reason: null },
    });
    expect(view.sends).toEqual({ digest: "digest-1" });
    expect(view.status).toBe(`${NOTHING_NEW} The file isn't kept in Bank statements yet.`);
  });

  it("that is kept says so, and has nothing to send", () => {
    const view = viewOf(shown(none({ kept: true })));
    expect(view.screen).toMatchObject({ kept: "The file is kept in Bank statements.", keep: null });
    expect(view.sends).toBeNull();
  });

  it("and no booked row says nothing of keeping it", () => {
    const view = viewOf(shown(none({ bookings: null })));
    expect([view.screen, view.sends]).toMatchObject([{ kept: null, keep: null }, null]);
  });

  it("can't be kept while Settings need fixing, with the reason, nor sent twice", () => {
    const unread = lock({ state: "unavailable", message: "Signer: Fill it in." });
    const waits = viewOf(shown(none({ kept: false })), unread);
    expect(waits).toMatchObject({
      sends: null,
      screen: { keep: { disabled: true, reason: "Keep the File is unavailable. Signer: Fill it in." } },
    });
    expect(viewOf(sent(none({ kept: false })))).toMatchObject({
      sends: null,
      status: "Starting to keep the file...",
      screen: { keep: { saving: true } },
    });
  });

  it("says that something changed when there is still a file to keep", () => {
    const preview = none({ kept: false, digest: "digest-2" });
    const changed: ImportAction[] = [...sent(READY), { type: "import-refused", message: "Changed.", preview }];
    expect(screenAt("nothing", changed).changed).toBe("Changed.");
    expect(viewOf(changed)).toMatchObject({ sends: { digest: "digest-2" }, status: null });
  });

  it("whose answer is lost says only that the file may not be kept: it had no row to add", () => {
    const lost: ImportAction = { type: "import-unheard", message: "No answer.", beside: null };
    expect(screenAt("stuck", [...sent(none({ kept: false })), lost]).message).toBe(`No answer. ${KEEP_UNKNOWN}`);
  });
});

describe("a file that can't be imported", () => {
  const refused = (kind: ImportRefusalKind) => shown({ state: "refused", kind, message: "Why." });

  it.each<[ImportRefusalKind, string, boolean, boolean]>([
    ["too-big", "This File Can't Be Imported", false, false],
    ["unknown-format", "This File Can't Be Imported", false, false],
    ["unreadable-rows", "This File Can't Be Imported", false, false],
    ["no-rows", "This File Can't Be Imported", false, false],
    ["other-account", "This File Can't Be Imported", false, false],
    ["run-going", "Another Run Is Going", true, false],
    ["year-not-in-sheet", "This File Can't Be Imported", false, true],
    ["in-other-words", "This File Can't Be Imported", false, true],
    ["folder-not-in-drive", "This File Can't Be Imported", false, true],
    ["sheet-not-ready", "Nothing Can Be Imported Now", false, true],
    ["record-not-ready", "Nothing Can Be Imported Now", false, true],
    ["earlier-import-unfinished", "Nothing Can Be Imported Now", false, true],
    ["rules-not-ready", "Nothing Can Be Imported Now", false, true],
  ])("%s: %s", (kind, title, again, support) => {
    const view = viewOf(refused(kind));
    expect(view.screen).toMatchObject({ title, message: "Why.", tryAgain: again ? "Try Again" : null, support: null });
    expect(view.wantsSupport).toBe(support);
  });

  it("names support once it is known, and only where the admin can't fix it", () => {
    const support = { name: "Support", email: "support@example.org", problemId: null, unsent: [] };
    const known: ImportAction = { type: "support-shown", support };
    const view = viewOf([...refused("record-not-ready"), known]);
    expect(view).toMatchObject({
      wantsSupport: false,
      screen: { support: { name: "Support", email: "support@example.org" } },
    });
    expect(screenAt("stuck", [known, ...refused("no-rows")]).support).toBeNull();
    const nobody = { ...known, support: { ...support, name: null, email: null } };
    expect(screenAt("stuck", [...refused("record-not-ready"), nobody]).support).toBeNull();
  });
});

describe("a preview that couldn't be made", () => {
  it("offers to try again, but not for a file that couldn't be read", () => {
    const failed = (message: string, again: boolean): ImportAction[] => [
      chosen,
      { type: "preview-failed", n: 1, message, problemId: "p1", again },
    ];
    expect(screenAt("stuck", failed("Couldn't check it.", true))).toMatchObject({
      title: "The File Couldn't Be Checked",
      problemId: "p1",
      tryAgain: "Try Again",
    });
    expect(screenAt("stuck", failed(FILE_UNREAD, false)).tryAgain).toBeNull();
  });

  it("passes over an answer about an earlier file, or one that was cancelled", () => {
    const late: ImportAction = { type: "preview-shown", n: 1, preview: READY };
    expect(viewOf([chosen, { type: "file-sent", n: 2, seen: null }, late]).screen.at).toBe("checking");
    expect(viewOf([chosen, { type: "cancelled" }, late]).screen.at).toBe("choose");
  });
});

describe("Import refused because Google doesn't take the sign-in", () => {
  it("says so once: the button that can't be clicked any more doesn't say it again", () => {
    const message = "The app isn't signed in to Google any more.";
    const unread = lock({ state: "unavailable", message, problemId: "s1" });
    const reason = `Import is unavailable. ${message}`;
    expect(screenAt("preview", shown(READY), unread).confirm).toMatchObject({ refused: null, reason });
    const clicked: ImportAction[] = [...shown(READY), { type: "import-sent" }, { type: "import-refused", message }];
    expect(screenAt("preview", clicked, unread).confirm).toMatchObject({
      refused: { message },
      disabled: true,
      reason: null,
      describedBy: null,
    });
  });
});

describe("a run that was in the way", () => {
  const free: ImportAction = { type: "start-available" };
  const refused = (byRun: boolean): ImportAction[] => [
    ...shown(READY),
    { type: "import-sent" },
    { type: "import-refused", message: "A run is going.", byRun },
  ];

  it("isn't said to be going once Import is available again, and any other refusal stays", () => {
    expect(screenAt("preview", [...refused(true), free]).confirm.refused).toBeNull();
    expect(screenAt("preview", [...refused(false), free]).confirm.refused?.message).toBe("A run is going.");
  });

  it("has ended for a file whose preview it stood in the way of, which can be checked again", () => {
    const waits = shown({ state: "refused", kind: "run-going", message: "A run is going." });
    expect(screenAt("stuck", [...waits, free])).toMatchObject({
      title: "The Other Run Has Ended",
      message: "The file can be checked again now.",
      tryAgain: "Try Again",
    });
    const cant = shown({ state: "refused", kind: "no-rows", message: "No rows." });
    expect(screenAt("stuck", [...cant, free]).message).toBe("No rows.");
  });
});

describe("the new rows' columns", () => {
  it("leave Vendor 180px or stack", () => {
    const css = readFileSync(join(import.meta.dirname, "../src/app/web/styles/app.css"), "utf8");
    const px = (rule: RegExp) => Number(rule.exec(css)![1]);
    const beside = ["ledger__date", "import-month", "import-category", "import-amount"].map((c) =>
      px(new RegExp(`^\\.${c} \\{\\s+width: (\\d+)px;`, "m")),
    );
    const stacksUpTo = px(/@container \(max-width: (\d+)px\) \{\s+\.import-rows/);
    // The card's two borders are in it too.
    expect(stacksUpTo + 1 - 2 - beside.reduce((a, b) => a + b)).toBeGreaterThanOrEqual(180);
  });
});

describe("the import as a run", () => {
  const step = (of: number): PanelAction => ({ type: "event", event: { type: "step", n: 1, of, name: "Keeping it" } });

  it("that only keeps the file has a title of its own, going and ended", () => {
    const over: PanelAction = { type: "event", event: { type: "done", outcome: "finished", counts: { kept: 1 } } };
    const titles = (...actions: PanelAction[]) => screenAt("run", [], run(started, ...actions)).title;
    expect([titles(step(1)), titles(step(1), over)]).toEqual(["Keeping the File", "File Kept"]);
    expect([titles(step(3)), titles(step(3), over)]).toEqual(["Importing", "Import Finished"]);
  });

  it("isn't shown in place of its own preview until its check is done: that can come back changed", () => {
    const checking = lock({ state: "held", ours: true, starting: IMPORT_RUN, banner: "A run is going." });
    expect(viewOf([...shown(READY), { type: "import-sent" }], checking).screen.at).toBe("preview");
    // A page that was loaded again shows it, and one whose answer was lost doesn't take it for a run that started.
    expect(viewOf([], checking).screen).toMatchObject({ at: "run", title: "Importing", next: null });
    const lost: ImportAction = { type: "import-unheard", message: "", beside: null };
    expect(viewOf([...shown(READY), { type: "import-sent" }, lost], checking).runSeen).toBe(false);
  });

  it("shows while it goes, whatever else was on screen, and to a page that was just opened", () => {
    for (const actions of [[], shown(READY)])
      expect(screenAt("run", actions, run(started))).toMatchObject({ title: "Importing", next: null });
  });

  it("shows how it ended until another file is chosen, and doesn't come back when that is cancelled", () => {
    const done = run(...ended("finished", "Imported 2 rows into October."));
    expect(screenAt("run", [], done)).toMatchObject({ title: "Import Finished", next: "months" });
    const next: ImportAction[] = [{ type: "file-sent", n: 1, seen: endedImport(done) }, { type: "cancelled" }];
    expect(viewOf(next, done).screen.at).toBe("choose");
    const another = run(
      ...ended("finished", "Imported 1 row."),
      { ...started, runId: "i2" },
      ended("finished", "x")[1]!,
    );
    expect(viewOf(next, another).screen.at).toBe("run");
  });

  it("that failed never reads as imported", () => {
    const failed = run(...ended("failed", "Step 1 of 2 failed: The rows couldn't be added."));
    expect(screenAt("run", [], failed)).toMatchObject({ title: "The Import Didn't Finish" });
  });
});

describe("an import whose end nobody can tell", () => {
  it("is told in the server's own sentence", () => {
    expect(ROWS_UNKNOWN).toBe(IMPORT_FAILED.unknown);
  });

  const lost: ImportAction[] = [
    ...shown(READY),
    { type: "import-sent" },
    { type: "import-unheard", message: "ACU Int'l Books isn't running.", beside: null },
  ];

  it("says so when the server stopped before it answered", () => {
    expect(screenAt("stuck", lost)).toMatchObject({
      title: "The Import Didn't Finish",
      message: `ACU Int'l Books isn't running. ${ROWS_UNKNOWN}`,
    });
  });

  it("gives way to the import once that is seen to have started, and not to the one before it", () => {
    expect(viewOf(lost, run(started)).runSeen).toBe(true);
    const before = run(...ended("finished", "Imported."));
    const beside: ImportAction[] = [...lost.slice(0, -1), { type: "import-unheard", message: "", beside: "i1" }];
    expect(viewOf(beside, before).runSeen).toBe(false);
    expect(viewOf([...lost, { type: "run-seen" }], before).screen.at).toBe("run");
  });

  it("says so when the app restarted during the run", () => {
    const gone = run(started, { type: "run-gone", message: "The app restarted during the run.", problemId: "p1" });
    expect(screenAt("run", [], gone)).toMatchObject({
      title: "The Import Didn't Finish",
      notice: `The app restarted during the run. ${IMPORT_UNKNOWN}`,
      next: "months",
    });
  });
});

describe("an earlier import that stopped", () => {
  const STOPPED: ImportPreview = { state: "refused", kind: "earlier-import-unfinished", message: "Call support." };
  const TO_FINISH: FinishPreview = {
    state: "ready",
    digest: "finish-1",
    imports: [
      {
        file: "DE…0000_EUR.csv",
        date: "02.11.2026",
        months: [
          { name: "September 2026", rows: 3, importAgain: false, effect: "Its 3 rows are in.", toImport: [] },
          {
            name: "October 2026",
            rows: 1,
            importAgain: true,
            effect: "Its row never reached the sheet.",
            toImport: [{ date: "02.10.2026", amount: "€12.50" }],
          },
        ],
      },
    ],
  };
  const refusedWith = (finish: FinishPreview): ImportAction[] => [
    chosen,
    { type: "preview-shown", n: 1, preview: STOPPED, finish },
  ];
  const toFinish = refusedWith(TO_FINISH);

  it("shows what finishing it does, the rows to look for first, and one button, which sends no file", () => {
    expect(screenAt("unfinished", toFinish)).toEqual({
      at: "unfinished",
      changed: null,
      imports: [
        {
          key: "0",
          heading: "DE…0000_EUR.csv, imported on 02.11.2026",
          months: [
            { name: "September 2026", effect: "Its 3 rows are in." },
            { name: "October 2026", effect: "Its row never reached the sheet." },
          ],
        },
      ],
      look: [{ key: "0", month: "October 2026", date: "02.10.2026", amount: "€12.50" }],
      finish: expect.objectContaining({ label: "Finish the Last Import", disabled: false, refused: null }),
    });
    expect(viewOf(toFinish)).toMatchObject({
      sends: null,
      finishes: { digest: "finish-1" },
      status: "An earlier import has to be finished first.",
    });
  });

  it("found at the click on Import shows the same as for a file just chosen, whatever that is", () => {
    const answers: FinishPreview[] = [
      TO_FINISH,
      { state: "refused", message: "The app can't tell. Call support." },
      { state: "going", message: "A run is going." },
      { state: "nothing", message: "Every import is finished." },
    ];
    for (const finish of answers) {
      const clicked: ImportAction[] = [
        chosen,
        { type: "preview-shown", n: 1, preview: READY },
        { type: "import-sent" },
        { type: "import-refused", message: "Call support.", preview: STOPPED, finish },
      ];
      expect(viewOf(clicked).screen).toEqual(viewOf(refusedWith(finish)).screen);
    }
  });

  it("can't be finished while a run is going, with the reason, nor twice at once", () => {
    const held = lock({ state: "held", ours: false, banner: "A run is going." });
    expect(viewOf(toFinish, held).finishes).toBeNull();
    expect(screenAt("unfinished", toFinish, held).finish).toMatchObject({ disabled: true, describedBy: BANNER_ID });
    const sending: ImportAction[] = [...toFinish, { type: "import-sent" }];
    expect(viewOf(sending)).toMatchObject({ finishes: null, status: "Starting to finish the last import..." });
    expect(after(...sending, { type: "cancelled" }).phase.at).toBe("unfinished");
  });

  it("the app can't finish by itself still goes to support, in the finish's own words", () => {
    const actions = refusedWith({ state: "refused", message: "The app can't tell. Call support." });
    expect(screenAt("stuck", actions)).toMatchObject({
      title: "Nothing Can Be Imported Now",
      message: "The app can't tell. Call support.",
    });
    expect(viewOf(actions).wantsSupport).toBe(true);
  });

  it("somebody finished in the meantime, a run or support: the file can be checked again", () => {
    const actions = refusedWith({ state: "nothing", message: "Every import is finished." });
    expect(screenAt("stuck", actions)).toMatchObject({
      title: "Nothing Left to Finish",
      message: "Every import is finished now. The file can be checked again.",
      tryAgain: "Try Again",
      support: null,
    });
    expect(viewOf(actions).wantsSupport).toBe(false);
  });

  it("asks for the Mac to stay open and online while an import or a finish goes, naming how it ends", () => {
    const step = (of: number): PanelAction => ({ type: "event", event: { type: "step", n: 1, of, name: "Step" } });
    const going: PanelAction = { type: "started", runId: "f1", kind: FINISH_RUN };
    const keep = (title: string) => `Keep this Mac open and online until you see ${title}.`;
    expect(screenAt("run", [], run(going, step(2))).keepOpen).toBe(keep("Last Import Finished"));
    expect(screenAt("run", [], run(started, step(3))).keepOpen).toBe(keep("Import Finished"));
    // Alone, or with the step for cash withdrawals after it.
    for (const of of [1, 2]) expect(screenAt("run", [], run(started, step(of))).keepOpen).toBe(keep("File Kept"));
    const over: PanelAction = { type: "event", event: { type: "done", outcome: "finished", counts: {}, message: "" } };
    expect(screenAt("run", [], run(going, over)).keepOpen).toBeNull();
  });

  it("changed since: the new preview takes its place; a run in the way leaves it, until that has ended", () => {
    const sent: ImportAction[] = [...toFinish, { type: "import-sent" }];
    const now = { ...TO_FINISH, digest: "finish-2" };
    const changed: ImportAction[] = [...sent, { type: "import-refused", message: "It changed.", finish: now }];
    expect(screenAt("unfinished", changed).changed).toBe("It changed.");
    expect(viewOf(changed)).toMatchObject({ finishes: { digest: "finish-2" }, status: null });

    const inTheWay: ImportAction[] = [...sent, { type: "import-refused", message: "A run is going.", byRun: true }];
    expect(screenAt("unfinished", inTheWay).finish.refused?.message).toBe("A run is going.");
    expect(screenAt("unfinished", [...inTheWay, { type: "start-available" }]).finish.refused).toBeNull();
  });

  it("with no answer to the click says that it isn't known", () => {
    const lost: ImportAction[] = [
      ...toFinish,
      { type: "import-sent" },
      { type: "import-unheard", message: "ACU Int'l Books isn't running.", beside: null },
    ];
    expect(screenAt("stuck", lost).message).toBe(`ACU Int'l Books isn't running. ${FINISH_UNKNOWN}`);
  });

  it("has titles of its own as it goes and once it ended, and the bank's file comes next", () => {
    const going: PanelAction = { type: "started", runId: "f1", kind: FINISH_RUN };
    const end = (outcome: "finished" | "failed"): PanelAction => ({
      type: "event",
      event: { type: "done", outcome, counts: {}, message: "" },
    });
    expect(screenAt("run", [], run(going))).toMatchObject({ title: "Finishing the Last Import", next: null });
    expect(screenAt("run", [], run(going, end("finished")))).toMatchObject({
      title: "Last Import Finished",
      next: "file",
    });
    expect(screenAt("run", [], run(going, end("failed")))).toMatchObject({
      title: "The Run Didn't Finish",
      next: "file",
    });
  });

  it("says of a finish the app lost that it isn't known whether it finished, not how much was imported", () => {
    const gone = run(
      { type: "started", runId: "f1", kind: FINISH_RUN },
      { type: "run-gone", message: "The app restarted during the run.", problemId: "p1" },
    );
    expect(screenAt("run", [], gone)).toMatchObject({
      notice: `The app restarted during the run. ${FINISH_UNKNOWN}`,
      next: "file",
    });
  });

  it("with a run going by the time the app looks at it: the admin waits, and isn't sent to support", () => {
    const actions = refusedWith({ state: "going", message: "A run is going." });
    expect(screenAt("stuck", actions)).toMatchObject({
      title: "Another Run Is Going",
      message: "A run is going.",
      tryAgain: "Try Again",
      support: null,
    });
    expect(viewOf(actions).wantsSupport).toBe(false);
    expect(screenAt("stuck", [...actions, { type: "start-available" }]).title).toBe("The Other Run Has Ended");
  });

  it("doesn't say that finishing changes the import record: where no row landed, it gets no line", () => {
    expect(IMPORT_WORDS.finish.also).toBe(
      "No row in the finance sheet is added, changed or removed. It can't be undone yet.",
    );
  });
});
