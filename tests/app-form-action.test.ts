// Filing a Missing Receipt Form with one click (POST /api/forms/approve) on the app's own wiring over the fakes: each
// answer it can get, the pages after it, and the app's own undo. What it writes, and what a
// write that stops leaves, is tests/receipts-inbox-records.test.ts's. Synthetic data only.

import { describe, expect, it } from "vitest";
import type { ItemDetail, ItemRefused, LineOffer, MonthsView, UndoPreview, WaitingReceipts } from "../src/app/api";
import { FORM_HALF_FILED, NOT_A_FORM } from "../src/app/server/forms";
import { cell } from "../src/sandbox/fakes/sheets";
import { formatKey, itemIdOf } from "../src/shared/items/key";
import { ITEMS_TAB, readLines, stateOf } from "../src/shared/items/line";
import { ASKS_PAYMENT } from "../src/tools/receipts-inbox/form-plan";
import { FORM_SAYS } from "../src/tools/receipts-inbox/records";
import {
  atLook,
  events,
  FINANCE,
  lockRecord,
  plantSupportRun,
  post,
  PROGRAM,
  readLog,
  TOOL,
} from "./helpers/app-context";
import {
  BAKERY_LINE,
  BOOKS_LINE,
  bothYears,
  DECEMBER,
  type FormsApp,
  formsApp,
  JANUARY,
  NEXT,
  PIANO_LINE,
  TYPED,
} from "./helpers/forms-app";
import { PNG } from "./helpers/attachment-files";
import { problemsOf, reportOn } from "./helpers/problem-report";
import { BAKERY, BOOKS, FOLDERS, itemIdFor, itemOn, OCTOBER } from "./helpers/receipts-app";

const [DETAILS, RECEIPT] = [4, 5];
const NAME = "Example Bakery_€14.00_05.10.2026_MDR.pdf";
const FOLDER = "(10) October 2026 Receipts";
const DUPLICATES = "Duplicates";
const ITEM = itemIdOf(`1/${BAKERY_LINE.key}`);
const DONE = "Filed the Missing Receipt Form on the payment. Made by Demo program.";
const RUN_ID = /^\d{8}-\d{6}-[a-z0-9]{6}-1$/;

const bakeryRow = ({ fakes }: FormsApp) => fakes.sheet(FINANCE).tab(OCTOBER).grid[1]!;
const itemStates = ({ fakes }: FormsApp) =>
  readLines(fakes.sheet(TOOL).tab(ITEMS_TAB).grid).map((l) => stateOf(l as Parameters<typeof stateOf>[0]));
const refusal = (status: number) => Object.assign(new Error("Not allowed"), { status });

/** The app with an empty Needs attention tab, and the bakery's form as the admin would send it. */
async function ready() {
  const w = await formsApp();
  await w.items([]);
  return { w, body: { line: BAKERY_LINE, ...TYPED, mark: await w.markOf(BAKERY_LINE) } };
}

async function undo(w: FormsApp, change: string): Promise<number> {
  const path = `/api/undo/changes/${change}`;
  const { digest } = await w.ok<UndoPreview>(path);
  return (await post(w.app, path, { digest })).status;
}

/** Reopens the bakery's Missing Receipt item, which undoes the change that closed it. */
async function reopen(w: FormsApp): Promise<number> {
  const { seen } = await w.ok<ItemDetail>(`/api/items/${ITEM}`);
  const send = (body: object) => post(w.app, `/api/items/${ITEM}/reopen`, { seen, ...body });
  const asked = (await (await send({})).json()) as ItemRefused;
  return (await send({ digest: asked.undo!.digest })).status;
}

describe("a click that files a form", () => {
  it("files it as one Change with no run, says who made it, and is undone whole when the admin reopens the item", async () => {
    const { w, body } = await ready();
    const states = async () => (await w.ok<ItemDetail>(`/api/items/${ITEM}`)).item;
    expect((await states()).state).toBe("needs-you");
    const row = structuredClone(bakeryRow(w));

    const { status, body: said } = await w.approve(body);
    expect([status, said]).toEqual([
      200,
      { says: DONE, change: expect.stringMatching(RUN_ID) as string, warnings: [] },
    ]);
    expect([w.forms(), itemStates(w)]).toEqual([[[NAME, FOLDER]], ["closed"]]);
    expect([bakeryRow(w)[DETAILS]!.text, bakeryRow(w)[RECEIPT]!.chipUris.length]).toEqual(["Missing Receipt Form", 1]);
    const { runs, changes } = await readLog(w.fakes, w.toolFolder);
    expect([runs.map((r) => r.kind), [...changes.keys()], lockRecord(w.fakes).run]).toEqual([
      ["single action"],
      [said.change],
      "",
    ]);
    expect(await states()).toMatchObject({ state: "closed", how: "The admin made a Missing Receipt Form" });

    expect(await reopen(w)).toBe(200);
    expect([w.forms(), bakeryRow(w)]).toEqual([[[NAME, DUPLICATES]], row]);
    expect((await states()).state).toBe("needs-you");
    expect(w.served).toEqual([]);
  });

  it("counts the payment as Done in its month, until it is undone", async () => {
    const { w } = await ready();
    // With no Category it would still need the admin.
    bakeryRow(w)[3] = cell("Supplies");
    const october = async () => {
      const { done, needsYou, lines } = (await w.ok<MonthsView>("/api/months")).months[0]!;
      return [done, needsYou, lines[0]!.state];
    };
    expect(await october()).toEqual([0, 6, "needs-you"]);
    const { body } = await w.approve({ line: BAKERY_LINE, ...TYPED, mark: await w.markOf(BAKERY_LINE) });
    expect(await october()).toEqual([1, 5, "done"]);
    expect(await undo(w, body.change!)).toBe(200);
    expect(await october()).toEqual([0, 6, "needs-you"]);
  });

  it("takes the place of a run's old N/A: the card says so, the answer doesn't, and undo brings the N/A and its note back", async () => {
    const { w } = await ready();
    const row = bakeryRow(w);
    [row[3], row[DETAILS], row[RECEIPT]] = [cell("Meals"), cell("No receipt needed: bank fee"), cell("N/A")];
    const before = structuredClone(row);
    const [form] = await w.prepare(BAKERY_LINE);
    expect(form!.card?.says).toEqual([
      "This bank line has an N/A under Receipt, from an earlier Category that needed no receipt. The form replaces the N/A and its note in Details.",
    ]);
    const { status, body: said } = await w.approve({ line: BAKERY_LINE, ...TYPED, mark: form!.card!.mark });
    // By then the line has no N/A.
    expect([status, said.warnings]).toEqual([200, []]);
    expect([bakeryRow(w)[DETAILS]!.text, bakeryRow(w)[RECEIPT]!.chipUris.length]).toEqual(["Missing Receipt Form", 1]);
    expect(await undo(w, said.change!)).toBe(200);
    expect([bakeryRow(w), w.forms()]).toEqual([before, [[NAME, DUPLICATES]]]);
  });

  it("says what the form left out of what was typed", async () => {
    const { w, body } = await ready();
    const { body: said } = await w.approve({ ...body, purpose: "Breakfast, paid to DE00 1234 5678 9012 3456 78" });
    expect(said.warnings).toEqual(["Bank details were left out of the form's text."]);
  });

  it.each([
    ["December", 0, "2026 Demo Finances", "(12) December 2026 Receipts"],
    ["January", 1, "2027 Demo Finances", "(1) January 2027 Receipts"],
  ])(
    "with two years open, one for a payment of %s goes in that year's sheet and folder alone, and undo takes it back",
    async (_, at, yearFolder, month) => {
      const w = await formsApp();
      await w.items([]);
      const { december, january } = await bothYears(w);
      const line = [december, january][at]!;
      const { drive } = w.fakes;
      const grids = () => [w.fakes.sheet(FINANCE).tab(DECEMBER).grid, w.fakes.sheet(NEXT).tab(JANUARY).grid];
      const before = structuredClone(grids());
      const place = () => {
        const names: string[] = [];
        const { folderId } = drive.files.find((f) => f.name.includes("_MDR"))!;
        for (let id = folderId; id !== drive.driveId; id = drive.folders.find((f) => f.id === id)!.parentId)
          names.unshift(drive.folderName(id));
        return names;
      };

      const { status, body } = await w.approve({ line, ...TYPED, mark: await w.markOf(line) });
      expect(status).toBe(200);
      const [its, other] = [grids()[at]!, grids()[1 - at]!];
      expect([its[1]![DETAILS]!.text, its[1]![RECEIPT]!.chipUris.length]).toEqual(["Missing Receipt Form", 1]);
      expect(place()).toEqual([yearFolder, "Demo test", month]);
      expect(other).toEqual(before[1 - at]);

      expect(await undo(w, body.change!)).toBe(200);
      expect(grids()).toEqual(before);
      expect(place()).toEqual([yearFolder, "Demo test", DUPLICATES]);
    },
  );

  it("leaves a form that the next runs leave alone: Bring In Receipts, and Mark rows that need no receipt", async () => {
    const { w, body } = await ready();
    const { drive, gmail } = w.fakes;
    gmail.labels.set(PROGRAM.emailLabel, []);
    // Both runs have something to do: a receipt that came in for the same payment, and a bank fee beside it.
    const scan = w.put(FOLDERS.inbox, "One.pdf", BAKERY);
    w.fakes.sheet(FINANCE).tab(OCTOBER).grid[3]![3] = cell("Bank Fees");
    await w.approve(body);
    const its = () => {
      const form = drive.files.find((f) => f.name === NAME);
      const lines = readLines(w.fakes.sheet(TOOL).tab(ITEMS_TAB).grid).filter(
        (l) => l.known && formatKey(l.key) === `1/${BAKERY_LINE.key}`,
      );
      return structuredClone({ form, row: bakeryRow(w), items: lines });
    };
    const before = its();
    expect([before.form !== undefined, before.items.length]).toEqual([true, 1]);

    const bringIn = { kind: "bring-in-receipts", amazon: "skip" };
    for (const run of [bringIn, { kind: "mark-no-receipt" }, bringIn]) {
      const { runId } = (await (await post(w.app, "/api/runs", run)).json()) as { runId: string };
      expect((await events(w.app, runId)).at(-1)).toMatchObject({ outcome: "finished" });
      expect(its()).toEqual(before);
    }
    expect(w.fakes.sheet(FINANCE).tab(OCTOBER).grid[3]![RECEIPT]!.text).toBe("N/A");
    // One item for the receipt that came in, and none for the form.
    const files = readLines(w.fakes.sheet(TOOL).tab(ITEMS_TAB).grid).flatMap((l) =>
      l.known && l.key.subject.type === "file" ? [l.key.subject.fileId] : [],
    );
    expect(files).toEqual([scan]);
    expect(w.forms()).toEqual([[NAME, FOLDER]]);
  });

  it("two at once file one form", async () => {
    const { w, body } = await ready();
    const answers = await Promise.all([w.approve(body), w.approve(body)]);
    expect(answers.map((a) => a.status)).toEqual([200, 409]);
    expect(answers[1]!.body).toEqual({ error: "This payment has a receipt already." });
    expect(w.forms()).toHaveLength(1);
  });
});

describe("a click that is refused, with nothing written or logged", () => {
  const CASES: [string, (w: FormsApp) => void, object, number, object][] = [
    ["the line changed", (w) => (bakeryRow(w)[1] = cell("Example Cafe")), {}, 409, { error: FORM_SAYS.changed }],
    ["the line is gone", (w) => (bakeryRow(w)[2] = cell("€14.01")), {}, 409, { error: FORM_SAYS.lineGone }],
    ["a run is going", (w) => plantSupportRun(w.fakes), {}, 409, { error: expect.any(String), runGoing: true }],
    [
      "a run starts before the write",
      (w) => atLook(w.fakes, 2, () => plantSupportRun(w.fakes)),
      {},
      409,
      { error: expect.any(String), runGoing: true },
    ],
    [
      "the line changed after the check",
      (w) => atLook(w.fakes, 2, () => (bakeryRow(w)[RECEIPT] = cell("N/A"))),
      {},
      409,
      { error: expect.stringMatching(/^The Receipt cell isn't empty/) },
    ],
    ["the signature is gone", (w) => (w.mac.signature = null), {}, 422, { error: FORM_SAYS.noSignature }],
    [
      "the signature is another picture",
      (w) => (w.mac.signature = Uint8Array.from([...PNG, 0])),
      {},
      409,
      { error: FORM_SAYS.papersChanged },
    ],
    [
      "nothing says that it is a payment out, and the admin didn't",
      () => {},
      { isPayment: undefined },
      422,
      { error: ASKS_PAYMENT, field: "isPayment" },
    ],
    [
      "a field doesn't fit",
      () => {},
      { items: "A\nB\nC\nD" },
      422,
      { error: expect.stringContaining("Items"), field: "items" },
    ],
    [
      "Google is down",
      (w) => (w.fakes.sheet(FINANCE).readTabs = () => Promise.reject(refusal(503))),
      {},
      502,
      { error: expect.stringContaining("Nothing was changed."), problemId: expect.any(String) },
    ],
    ["it isn't a request", () => {}, { mark: undefined }, 400, { error: NOT_A_FORM }],
  ];
  it.each(CASES)("%s", async (what, change, over, status, says) => {
    const { w, body } = await ready();
    let before = "";
    if (what !== "a run starts before the write" && what !== "the line changed after the check") {
      change(w);
      before = await w.everything();
    } else change(w);
    expect(await w.approve({ ...body, ...over })).toEqual({ status, body: says });
    if (before !== "") expect(await w.everything()).toBe(before);
    expect([w.forms(), itemStates(w)]).toEqual([[], []]);
    expect((await readLog(w.fakes, w.toolFolder)).rows).toEqual([]);
  });

  it("over the limit, with the limit in Settings", async () => {
    const { w } = await ready();
    expect(await w.approve({ line: PIANO_LINE, ...TYPED, mark: "seen" })).toMatchObject({
      body: {
        error: "This payment is over the €100.00 limit for a Missing Receipt Form, so the vendor's receipt is needed.",
      },
    });
  });
});

describe("a click that stops half way says what is in, and undo takes it back", () => {
  const LEFT = ["The form isn't on the bank line.", "Undo moves the form to Duplicates."];

  it("when somebody fills the line once the form is in its folder: never the single action's own 409", async () => {
    const { w, body } = await ready();
    const { drive } = w.fakes;
    const upload = drive.upload.bind(drive);
    drive.upload = async (opts) => {
      if (opts.name === NAME) bakeryRow(w)[RECEIPT] = cell("N/A");
      return upload(opts);
    };
    const { status, body: said } = await w.approve(body);
    expect([status, said]).toEqual([
      502,
      {
        error: expect.stringContaining(FORM_HALF_FILED) as string,
        done: [`The form is in the folder "${FOLDER}".`],
        left: LEFT,
        change: expect.stringMatching(RUN_ID) as string,
      },
    ]);
    // A refusal, so there is no problem to report.
    expect(problemsOf(w)).toEqual([]);
    // Neither here nor in support's log is there anything of the sheet, or a row's number.
    expect(JSON.stringify([said, w.served])).not.toMatch(/Example Bakery|N\/A|"row"/);
    expect(await undo(w, said.change!)).toBe(200);
    expect([w.forms(), bakeryRow(w)[RECEIPT]!.text]).toEqual([[[NAME, DUPLICATES]], "N/A"]);
  });

  it("when Google refuses the line's write, and the next click files another", async () => {
    const { w, body } = await ready();
    const sheet = w.fakes.sheet(FINANCE);
    const write = sheet.writeCells.bind(sheet);
    sheet.writeCells = () => Promise.reject(refusal(403));
    const { status, body: said } = await w.approve(body);
    sheet.writeCells = write;
    expect([status, said.left]).toEqual([502, LEFT]);
    expect(w.served).toEqual([expect.stringMatching(/^Filing a Missing Receipt Form: it stopped half way: /)]);
    const report = await reportOn(w, said.problemId!);
    expect(report).toMatch(/^Where: Filing a Missing Receipt Form$/m);
    expect(report).toMatch(/^Outcome: failed$/m);
    expect(report).not.toMatch(/Example Bakery|14[.,]00/);
    expect((await w.approve(body)).status).toBe(200);
    expect(await undo(w, said.change!)).toBe(200);
    expect(w.forms().map(([, folder]) => folder)).toEqual([DUPLICATES, FOLDER]);
  });

  it("also when somebody renames a column of the tab just then, so that it can't be read again", async () => {
    const { w, body } = await ready();
    const { drive } = w.fakes;
    const sheet = w.fakes.sheet(FINANCE);
    const upload = drive.upload.bind(drive);
    drive.upload = async (opts) => {
      if (opts.name === NAME) {
        sheet.tab(OCTOBER).grid[0]![3] = cell("Kind");
        sheet.writeCells = () => Promise.reject(refusal(403));
      }
      return upload(opts);
    };
    const { status, body: said } = await w.approve(body);
    expect([status, said.done, said.left]).toEqual([502, [`The form is in the folder "${FOLDER}".`], LEFT]);
    expect(said.change).toMatch(RUN_ID);
  });

  it("only at its item: the form is filed, and the answer says what is missing", async () => {
    const { w, body } = await ready();
    const tool = w.fakes.sheet(TOOL);
    const fail = () => Promise.reject(refusal(503));
    Object.assign(tool, { batchUpdate: fail });
    expect(await w.approve(body)).toMatchObject({
      status: 200,
      body: {
        says: DONE,
        missed: "The form is filed, but the Needs attention tab may not say so.",
        problemId: expect.any(String) as string,
      },
    });
  });
});

describe("a month with no folder yet", () => {
  const withoutFolder = async () => {
    const made = await ready();
    const { folders } = made.w.fakes.drive;
    folders.splice(
      folders.findIndex((f) => f.name === FOLDER),
      1,
    );
    return made;
  };
  const octobers = ({ fakes }: FormsApp) => fakes.drive.folders.filter((f) => f.name === FOLDER).map((f) => f.id);

  it("gets it from the click, which holds the run lock while it makes it", async () => {
    const { w, body } = await withoutFolder();
    const { drive } = w.fakes;
    const create = drive.createFolder.bind(drive);
    const held: string[] = [];
    drive.createFolder = (...args) => {
      held.push(lockRecord(w.fakes).what);
      return create(...args);
    };
    expect((await w.approve(body)).status).toBe(200);
    expect([held, lockRecord(w.fakes).run, w.forms()]).toEqual([["File a Missing Receipt Form"], "", [[NAME, FOLDER]]]);
  });

  // The click clears that run's record from the lock, so no later run would tell of it (#670).
  it("says that an earlier run stopped, when it takes over the lock that one left: filed, and half filed", async () => {
    const STOPPED = /^The last run \(Fill categories, .+\) stopped at 1 of 1: Fill categories\. What it did is kept\.$/;
    const crashed = async () => {
      const made = await withoutFolder();
      plantSupportRun(made.w.fakes, new Date(made.w.fakes.now().getTime() - 11 * 60_000));
      return made;
    };
    const whole = await crashed();
    const filed = await whole.w.approve(whole.body);
    expect([filed.status, filed.body.stoppedRun]).toEqual([200, expect.stringMatching(STOPPED)]);
    expect(lockRecord(whole.w.fakes).run).toBe("");

    const half = await crashed();
    half.w.fakes.drive.createFolder = () => Promise.reject(new Error("Drive is down"));
    const { status, body } = await half.w.approve(half.body);
    expect([status, body.left !== undefined, body.stoppedRun]).toEqual([502, true, expect.stringMatching(STOPPED)]);

    const none = await ready();
    expect((await none.w.approve(none.body)).body.stoppedRun).toBeUndefined();
  });

  it("is refused while another run holds the lock by then, with nothing written", async () => {
    const { w, body } = await withoutFolder();
    // The click's own two looks find it free, and its take doesn't.
    atLook(w.fakes, 3, () => plantSupportRun(w.fakes));
    expect(await w.approve(body)).toMatchObject({ status: 409, body: { runGoing: true } });
    expect([octobers(w), w.forms()]).toEqual([[], []]);
  });

  it("gets one folder for a receipt and a form, though Drive's search doesn't show the new one yet", async () => {
    const { w, body } = await withoutFolder();
    const scan = w.put(FOLDERS.inbox, "Two.pdf", BOOKS);
    await w.items([itemOn(3, scan)]);
    w.fakes.drive.isSearchLate = true;
    const at = `/api/scans/${scan}`;
    const { offer } = await w.ok<LineOffer>(`${at}/offer?year=2026&key=${encodeURIComponent(BOOKS_LINE.key)}`);
    expect((await post(w.app, `${at}/file`, { line: BOOKS_LINE, mark: offer!.mark })).status).toBe(200);
    expect((await w.approve(body)).status).toBe(200);
    expect(octobers(w)).toHaveLength(1);
    expect(w.forms()).toEqual([[NAME, FOLDER]]);
  });
});

describe("the receipts' pages", () => {
  /** What the pages say of filing a waiting receipt on the bakery's line. */
  async function waiting() {
    const { w, body } = await ready();
    const scan = w.put(FOLDERS.inbox, "One.pdf", BAKERY);
    await w.items([itemOn(3, scan)]);
    const canFile = async () => {
      const at = `/api/scans/${scan}/offer?year=2026&key=${encodeURIComponent(BAKERY_LINE.key)}`;
      return (await w.ok<LineOffer>(at)).offer !== null;
    };
    expect((await w.ok<WaitingReceipts>("/api/scans")).receipts).toMatchObject([{ item: itemIdFor(3, scan) }]);
    return { w, body, canFile };
  }

  it("never offer the line once a form is on it, and offer it again once that is undone or its item reopened", async () => {
    for (const takeBack of [undo, (w: FormsApp) => reopen(w)]) {
      const { w, body, canFile } = await waiting();
      expect(await canFile()).toBe(true);
      const { body: said } = await w.approve(body);
      expect(await canFile()).toBe(false);
      expect(await takeBack(w, said.change)).toBe(200);
      expect(await canFile()).toBe(true);
    }
  });

  it.each<[string, number, (w: FormsApp) => void]>([
    [
      "stopped half way",
      502,
      (w) => {
        const { drive } = w.fakes;
        const upload = drive.upload.bind(drive);
        drive.upload = async (opts) => {
          if (opts.name === NAME) bakeryRow(w)[RECEIPT] = cell("N/A");
          return upload(opts);
        };
      },
    ],
    [
      "filed the form and not its item",
      200,
      (w) => void Object.assign(w.fakes.sheet(TOOL), { batchUpdate: () => Promise.reject(refusal(503)) }),
    ],
  ])("are read anew after a click that %s", async (_, status, breakIt) => {
    const { w, body, canFile } = await waiting();
    expect(await canFile()).toBe(true);
    breakIt(w);
    expect((await w.approve(body)).status).toBe(status);
    expect(await canFile()).toBe(false);
  });

  it("are read anew after a click that was refused because something changed, and not after one that a run refused", async () => {
    const { w, body, canFile } = await waiting();
    await canFile();
    const looks = async () => {
      w.calls();
      await canFile();
      return (w.calls()["finance.readTabs"] ?? 0) > 0;
    };
    plantSupportRun(w.fakes);
    expect((await w.approve(body)).body.runGoing).toBe(true);
    expect(await looks()).toBe(false);
    w.fakes.sheet(TOOL).tab("Run lock").grid.splice(1, 1);
    bakeryRow(w)[RECEIPT] = cell("N/A");
    expect((await w.approve(body)).status).toBe(409);
    expect(await canFile()).toBe(false);
  });
});
