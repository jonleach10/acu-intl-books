// Seam 1: POST /api/import/preview through the app's HTTP API, in-process on the fake ports. It says what importing a bank
// export would do, or why it can't, and writes, logs and keeps nothing. Every answer below is also checked for the whole
// account number, and everything Google holds for a change. Synthetic data only.

import { describe, expect, it } from "vitest";
import type { ImportPreview, ImportRefusalKind, Refused, RunView, StuckView } from "../src/app/api";
import { importPreview, NOTHING_NEW, NOTHING_TO_ADD, RECORD_UNREAD } from "../src/app/server/import-preview";
import { logReader } from "../src/app/server/log-reader";
import { monthFolderPath, resolveDriveTarget } from "../src/shared/config";
import { MAX_FILE_BYTES, NO_FILE, PREVIEW_FAILED } from "../src/app/server/routes/import-preview";
import { listenOnLoopback } from "../src/app/server/serve";
import { bankCsv } from "../src/sandbox/demo-data/bank-csv";
import type { FakePorts } from "../src/sandbox/fakes/ports";
import { cell, type FakeSheets, sheetRow } from "../src/sandbox/fakes/sheets";
import { importWhy } from "../src/shared/log/import-why";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { loadRules } from "../src/shared/rules/load";
import { SETTINGS_TAB } from "../src/shared/settings";
import { DRIVE_METHODS } from "../src/shared/write-path/drive";
import { GMAIL_METHODS } from "../src/shared/write-path/gmail";
import { SHEETS_METHODS, withLog } from "../src/shared/write-path/run";
import { LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { runImport } from "../src/tools/import-bank-statement/run";
import { events, gate, get, lockRecord, plantSupportRun, post, PROGRAM } from "./helpers/app-context";
import { logLine } from "./helpers/log-places";
import { demoContext } from "./helpers/log-rows";
import {
  ACCOUNT,
  ALL,
  booking,
  csv,
  FINANCE_TARGET,
  form,
  NAME,
  OCTOBER,
  OLD,
  PENDING,
  record,
  SEPTEMBER,
  SHOP,
  type Spec,
  TOOL_TARGET,
  UNKNOWN,
  withCookie,
  type World,
  world,
} from "./helpers/bank-import";

/** Sends the request, and checks what holds for every answer: nothing is written, and the account stays here. */
async function send(w: World, body: RequestInit["body"]): Promise<{ status: number; body: unknown }> {
  const before = stateOf(w.fakes);
  const res = await w.app.request("/api/import/preview", { method: "POST", headers: withCookie, body });
  const text = await res.text();
  expect(stateOf(w.fakes)).toEqual(before);
  expect(text).not.toContain(ACCOUNT.slice(2));
  expect(w.served.join("\n")).not.toMatch(/EXAMPLE|DE00|\.csv/);
  return { status: res.status, body: JSON.parse(text) };
}

async function preview(w: World, file: string | Uint8Array<ArrayBuffer>, name = NAME): Promise<ImportPreview> {
  const { status, body } = await send(w, form(file, name));
  if (status !== 200) throw new Error(`${status} ${JSON.stringify(body)}`);
  expect(w.served).toEqual([]);
  return body as ImportPreview;
}

type Ready = Extract<ImportPreview, { state: "ready" }>;
async function ready(w: World, file: string, name = NAME): Promise<Ready> {
  const view = await preview(w, file, name);
  if (view.state !== "ready") throw new Error(view.message);
  return view;
}

/** Everything a write would change. */
function stateOf({ spreadsheets, sheet, drive, gmail }: FakePorts) {
  return structuredClone({
    writes: spreadsheets.journal.length,
    sheets: spreadsheets.ids().map((id) => sheet(id).tabs.map((t) => [t.title, t.hidden, t.grid])),
    files: drive.files,
    folders: drive.folders,
    mail: gmail.modified,
  });
}

/** The file imported for real, by the importer with the program's rules. */
async function importNow({ fakes, finance, tool }: World, text: string) {
  const rules = await loadRules(tool, { otherCreditsCategory: "Other income" });
  if (!rules.ok) throw new Error(rules.sentences.join(" "));
  const result = await runImport(
    { sheets: finance, log: () => {} },
    {
      fileName: NAME,
      text,
      aliases: rules.book.table,
      program: PROGRAM,
      start: null,
      dryRun: false,
      target: FINANCE_TARGET,
      now: fakes.now(),
    },
  );
  expect([result.fatal, result.problems]).toEqual([null, []]);
}

const rowsIn = (sheets: FakeSheets, title: string, columns: number[]) =>
  sheets
    .tab(title)
    .grid.slice(1)
    .map((r) => columns.map((c) => r[c]?.text ?? ""));

const RECORD = "The import record isn't ready, so nothing can be imported. Call support.";
const drop = (sheets: FakeSheets, title: string) => void (sheets.tabs = sheets.tabs.filter((t) => t.title !== title));

describe("what the import would do", () => {
  it("gives the account, the dates, the counts, the months, the new rows and the notes", async () => {
    expect(await ready(await world(), csv(...ALL))).toEqual({
      state: "ready",
      file: "DE…0000_EUR_31-10-2026_0930.csv",
      accountLastFour: "0000",
      bookings: { first: "20.08.2026", last: "02.10.2026" },
      counts: { new: 4, alreadyIn: 0, pending: 1, beforeStart: 1 },
      cashLines: { withdrawals: [], fees: [], unknown: [], duplicates: [] },
      months: [
        { name: "September 2026", rows: 3, isNew: false },
        { name: "October 2026", rows: 1, isNew: true },
      ],
      monthsInWords: "September and October",
      nothing: null,
      rows: [
        {
          date: "05.09.2026",
          month: "September 2026",
          vendor: "Example Shop",
          category: "Supplies",
          amount: "€12.50",
          ruleMatched: true,
          needsNoReceipt: false,
        },
        {
          date: "06.09.2026",
          month: "September 2026",
          vendor: "EXAMPLE UNKNOWN",
          category: "",
          amount: "€8.00",
          ruleMatched: false,
          needsNoReceipt: false,
        },
        {
          date: "30.09.2026",
          month: "September 2026",
          vendor: "Example Bank",
          category: "Bank Fees",
          amount: "€2.50",
          ruleMatched: true,
          needsNoReceipt: true,
        },
        {
          date: "02.10.2026",
          month: "October 2026",
          vendor: "EXAMPLE PAYER",
          category: "Other income",
          amount: "+€2,318.75",
          ruleMatched: false,
          // The Categories tab says it needs none, but the import marks rows by its own list.
          needsNoReceipt: false,
        },
      ],
      notes: [
        "1 row is still pending at the bank, so it's left out. It comes with a later export, once it's booked.",
        "1 row booked before 01.09.2026, when imports start, is left out.",
      ],
      digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it("is what the import then does", async () => {
    const w = await world();
    const { rows } = await ready(w, csv(...ALL));
    await importNow(w, csv(...ALL));
    const shown = (month: string) =>
      rows.filter((r) => r.month === month).map((r) => [r.date, r.vendor, r.amount.replace("+", ""), r.category]);
    expect(rowsIn(w.finance, SEPTEMBER, [0, 1, 2, 3]).slice(1)).toEqual(shown("September 2026"));
    expect(rowsIn(w.finance, OCTOBER, [0, 1, 2, 3])).toEqual(shown("October 2026"));
  });

  it("counts an overlapping file's rows that are in already, and lists only the new ones", async () => {
    const w = await world();
    await importNow(w, csv(SHOP, UNKNOWN));
    const view = await ready(w, csv(...ALL));
    expect(view.counts).toEqual({ new: 2, alreadyIn: 2, pending: 1, beforeStart: 1 });
    expect(view.rows.map((r) => r.vendor)).toEqual(["Example Bank", "EXAMPLE PAYER"]);
  });

  it("has no rows and no months for a file with nothing new", async () => {
    const w = await world();
    await importNow(w, csv(SHOP, UNKNOWN));
    expect(await ready(w, csv(SHOP, UNKNOWN))).toMatchObject({
      counts: { new: 0, alreadyIn: 2, pending: 0, beforeStart: 0 },
      months: [],
      monthsInWords: "",
      nothing: NOTHING_NEW,
      rows: [],
      notes: [],
    });
    const pending = await ready(w, csv(PENDING));
    expect([pending.bookings, pending.counts.pending, pending.nothing]).toEqual([null, 1, NOTHING_TO_ADD]);
  });

  it("notes a possible duplicate and several rows left out, with no row numbers", async () => {
    const w = await world();
    const typed = booking("01.09.2026", "EXAMPLE BANK", -300);
    const { notes } = await ready(w, csv(typed, OLD, OLD, PENDING, booking(null, "EXAMPLE KIOSK", -100)));
    expect(notes).toEqual([
      "01.09.2026, Example Bank, €3.00 may be a duplicate. The month already has a line with this date and amount that no import added.",
      "2 rows are still pending at the bank, so they're left out. They come with a later export, once they're booked.",
      "2 rows booked before 01.09.2026, when imports start, are left out.",
    ]);
  });

  it("masks an account number in the file's name, and a bank reference in a vendor", async () => {
    const w = await world();
    const file = csv(booking("05.09.2026", `EXAMPLE ${ACCOUNT}`, -100));
    const names = [`export 1234567890.csv`, `${ACCOUNT.toLowerCase()}.csv`, "DE00 1234 5678 0000 0000 00.csv"];
    for (const name of names) {
      const view = await ready(w, file, name);
      expect(view.file).not.toMatch(/\d{5}|\d{4} \d{4}/);
      expect(view.rows[0]!.vendor).toBe("EXAMPLE …");
    }
    const typed = booking("01.09.2026", `EXAMPLE ${ACCOUNT}`, -300);
    expect((await ready(w, csv(typed))).notes).toEqual([
      expect.stringMatching(/^01\.09\.2026, EXAMPLE …, €3\.00 may be a duplicate\./),
    ]);
  });

  it("goes by the record in the tool spreadsheet once it has one", async () => {
    const w = await world();
    await importNow(w, csv(SHOP, UNKNOWN));
    const moved = w.finance.tab(LEDGER_TAB);
    w.finance.tabs = w.finance.tabs.filter((t) => t !== moved);
    await w.tool.addTab(LEDGER_TAB, moved.grid);
    expect((await ready(w, csv(...ALL))).counts).toMatchObject({ new: 2, alreadyIn: 2 });
  });
});

describe("the digest", () => {
  it("changes with the file, the rows to add and the import record, and with nothing else", async () => {
    const w = await world();
    const file = csv(...ALL);
    const digest = async (text = file, name = NAME) => (await ready(w, text, name)).digest;
    const first = await digest();
    await w.fakes.clock.advance(60_000);
    w.finance.tab(SEPTEMBER).grid.push(sheetRow({ date: "07.09.2026", amount: "€99.00", vendor: "Typed later" }));
    expect(await digest(file, "renamed.csv")).toBe(first);

    // A pending row more: the rows to add are the same.
    const otherFile = await digest(csv(...ALL, booking(null, "EXAMPLE KIOSK", -100)));
    // A line of the record that is none of the file's: the rows to add are the same.
    const { grid } = w.finance.tab(LEDGER_TAB);
    grid.push(["a1b2", "03.09.2026", "-1", "Example", SEPTEMBER, "", "", ""].map((t) => cell(t)));
    const otherRecord = await digest();
    grid.pop();
    expect(await digest()).toBe(first);
    // A rule's Vendor: the file and the record are the same.
    w.tool.tab("Vendors").grid[1]![1] = cell("Example Store");
    const otherRows = await digest();
    expect(new Set([first, otherFile, otherRecord, otherRows]).size).toBe(4);
  });
});

describe("refusals", () => {
  const NOT_READY = "The finance sheet isn't ready for an import:";
  const file = csv(...ALL);

  it.each<[string, ImportRefusalKind, string, string, ((w: World) => void)?]>([
    [
      "a PDF",
      "unknown-format",
      "This file isn't a bank export this program can read. Check that you downloaded the CSV export, not the PDF statement.",
      "%PDF-1.7\n%âãÏÓ",
    ],
    [
      "two rows that can't be read",
      "unreadable-rows",
      "2 rows in this file can't be read, so none of it can be imported. Download the export again, and call support if it keeps happening.",
      file.replace(";-12,5;", ";-twelve;").replace("06.09.2026;06.09.2026", "31.09.2026;31.09.2026"),
    ],
    [
      "no rows",
      "no-rows",
      "This file has no rows. Check the dates you chose at the bank, then download the export again.",
      csv(),
    ],
    [
      "another account",
      "other-account",
      "This file is for the account ending in 4321, but imports are for the account ending in 0000. Download the export for the account ending in 0000.",
      bankCsv("DE00123456780000004321", ALL),
    ],
    [
      "a record that holds a whole account number",
      "record-not-ready",
      RECORD,
      file,
      ({ finance }) => void (finance.tab(LEDGER_TAB).grid = record(ACCOUNT)),
    ],
    [
      "a year with no finance sheet",
      "year-not-in-sheet",
      "This file has bookings from 2027, but there is no finance sheet for 2027. Call support.",
      csv(booking("04.01.2027", "EXAMPLE SHOP", -100)),
    ],
    [
      "days of two years, when only the first one has a finance sheet",
      "year-not-in-sheet",
      "This file has bookings from 2027, but there is no finance sheet for 2027. Call support to import them. To import the rows before them now, download the file again with 31.12.2026 as its last day.",
      csv(SHOP, booking("04.01.2027", "EXAMPLE SHOP", -100)),
    ],
    [
      "no Template",
      "sheet-not-ready",
      `${NOT_READY} It has no Template tab. Call support.`,
      file,
      ({ finance }) => drop(finance, "Template"),
    ],
    [
      "no dropdown",
      "sheet-not-ready",
      `${NOT_READY} Its Template tab has no Category dropdown. Call support.`,
      file,
      ({ finance }) => void (finance.tab("Template").validation = { options: [], ranges: [] }),
    ],
    [
      "a Category missing from the dropdown",
      "sheet-not-ready",
      `${NOT_READY} The Category dropdown on its Template tab doesn't have "Bank Fees". Call support.`,
      file,
      ({ finance }) => void (finance.tab("Template").validation.options = ["Supplies", "Other income"]),
    ],
    [
      "columns out of place",
      "sheet-not-ready",
      `${NOT_READY} The columns of its Template tab or a month tab aren't where they should be. Call support.`,
      file,
      ({ finance }) => void (finance.tab(SEPTEMBER).grid = [[cell("x")]]),
    ],
    ["no import record", "record-not-ready", RECORD, file, ({ finance }) => drop(finance, LEDGER_TAB)],
    [
      "a record in the tool spreadsheet that lacks a line of the old one",
      "record-not-ready",
      RECORD,
      file,
      ({ finance, tool }) => {
        finance.tab(LEDGER_TAB).grid.push([cell("a1b2")]);
        void tool.addTab(LEDGER_TAB, record());
      },
    ],
  ])("%s", async (_what, kind, message, text, change) => {
    const w = await world();
    change?.(w);
    expect(await preview(w, text)).toEqual({ state: "refused", kind, message });
  });

  it("an earlier import that logged its rows and never reached the record", async () => {
    const w = await world();
    await w.tool.addTab(LEDGER_TAB, record());
    const logged = withLog(w.fakes, demoContext(TOOL_TARGET, { via: "app", why: "Import bank lines" }));
    await logged.start();
    const sheets = await logged.openSheets(FINANCE_TARGET);
    const why = importWhy("DE…0000.csv", w.fakes.now());
    const row = ["05.09.2026", "Example Shop", "12.50"].map((t) => ({ userEnteredValue: { stringValue: t } }));
    const { sheetId } = w.finance.tab(SEPTEMBER);
    const append = { appendCells: { sheetId, rows: [{ values: row }], fields: "userEnteredValue" } };
    await logged.under(why, why, () => sheets.batchUpdate([append]));
    expect(await preview(w, csv(...ALL))).toEqual({
      state: "refused",
      kind: "earlier-import-unfinished",
      message: "An earlier import may not have finished, so nothing can be imported. Call support.",
    });
    // The import itself, between its two writes.
    plantSupportRun(w.fakes);
    expect(await preview(w, csv(...ALL))).toEqual({
      state: "refused",
      kind: "run-going",
      message: expect.stringMatching(/ Try again when it finishes\.$/),
    });
  });

  it("a file that another app saved again in another encoding", async () => {
    const umlaut = csv(booking("05.09.2026", "EXAMPLE CAFÉ MÜNCHEN", -100));
    const w = await world();
    expect((await ready(w, umlaut)).rows[0]!.vendor).toBe("EXAMPLE CAFÉ MÜNCHEN");
    // And a PDF, whose bytes aren't text either.
    for (const other of [umlaut, "%PDF-1.7\n%âãÏÓ"])
      expect(await preview(w, new Uint8Array(Buffer.from(other, "latin1")))).toEqual({
        state: "refused",
        kind: "unknown-format",
        message:
          "This isn't the bank's CSV export as it was downloaded. Download it again, not the PDF statement, and choose it here without saving it in another app first.",
      });
  });

  it("a file with more unreadable rows than a call takes arguments", async () => {
    const [header] = csv().split("\n");
    const view = await preview(await world(), `${header}\n${"x\n".repeat(200_000)}`);
    expect(view).toMatchObject({ kind: "unreadable-rows", message: expect.stringMatching(/^200000 rows /) });
  });

  it("a file whose year folder, or the test folder in it, isn't in Drive: named before the click, not after it", async () => {
    const w = await world();
    const { drive } = w.fakes;
    const missing = (name: string) => ({
      state: "refused",
      kind: "folder-not-in-drive",
      message: `The folder "${name}" isn't in Drive, so there's nowhere to keep this file and none of it can be imported. Call support.`,
    });
    // The finance sheet lies in those folders too. The app looks once a launch that it is a test copy's, and has by now.
    expect((await ready(w, file)).counts.new).toBe(4);
    drive.folders = [...drive.folders].filter((f) => f.name !== "Demo test");
    expect(await preview(w, file)).toEqual(missing("Demo test"));
    drive.folders = drive.folders.filter((f) => f.name !== "2026 Demo Finances");
    expect(await preview(w, file)).toEqual(missing("2026 Demo Finances"));
    // A row that is only pending has no year yet, so no folder is looked for.
    expect((await ready(w, csv(PENDING))).nothing).toBe(NOTHING_TO_ADD);
    drive.addPath(["2026 Demo Finances", "Demo test"]);
    expect((await ready(w, file)).counts.new).toBe(4);
  });

  it("logs that can't be found because Settings name another drive", async () => {
    const w = await world();
    await w.tool.addTab(LEDGER_TAB, record());
    expect((await ready(w, file)).counts.new).toBe(4);
    w.fakes.drive.listFiles = async () => [];
    expect(await preview(w, file)).toEqual({ state: "refused", kind: "record-not-ready", message: RECORD });
  });

  it("vendor rules that aren't set up, or need fixing", async () => {
    const said = async (spec: Spec) => {
      const view = await preview(await world(spec), file);
      if (view.state !== "refused") throw new Error("not refused");
      expect(view.kind).toBe("rules-not-ready");
      return view.message;
    };
    expect(await said({ rules: null })).toBe("The vendor rules aren't set up yet. Call support.");
    expect(await said({ rules: { Vendors: [{ "Bank text starts with": "EXAMPLE SHOP" }] } })).toBe(
      "The vendor rules need fixing before anything can be imported. Vendors row 2, EXAMPLE SHOP: Fill in its Vendor.",
    );
  });

  // Not through the route: a setting the app needs is refused there before the preview is asked.
  it("no Other credits category", async () => {
    const { fakes } = await world({ otherCredits: null });
    const logs = logReader(fakes, PROGRAM, { production: false })!;
    const work = {
      ports: fakes,
      program: PROGRAM,
      financeSheets: [{ year: 2026, target: FINANCE_TARGET }],
      tool: TOOL_TARGET,
      drive: () => resolveDriveTarget(PROGRAM, {}),
      logs,
    };
    const bytes = new TextEncoder().encode(file);
    expect(await importPreview({ ...work, otherRun: async () => null }, { name: NAME, bytes })).toEqual({
      state: "refused",
      kind: "rules-not-ready",
      message: "Other credits category isn't filled in yet. Call support.",
    });
  });

  it("Settings that need fixing or name no tool spreadsheet, and a request with no file", async () => {
    const w = await world();
    w.tool.tab(SETTINGS_TAB).grid.find((r) => r[0]!.text === "Signer")![1] = cell("");
    const { status, body } = await send(w, form(file));
    expect([status, body]).toEqual([
      422,
      { error: expect.stringContaining("Signer: Fill in its Value."), problemId: expect.any(String) },
    ]);

    for (const none of [JSON.stringify({ file: "text" }), new FormData()])
      expect(await send(await world(), none)).toEqual({ status: 400, body: { error: NO_FILE } });

    const bare = await world({ app: { program: { ...PROGRAM, testToolSpreadsheetId: null } } });
    expect(await send(bare, form(file))).toEqual({
      status: 422,
      body: { error: expect.stringMatching(/tool spreadsheet/), problemId: expect.any(String) },
    });
  });
});

describe("a file over 5 MB", () => {
  const TOO_BIG = {
    state: "refused",
    kind: "too-big",
    message:
      "This file is over 5 MB, which is too big for a bank export. Check that you chose the CSV export, or download a shorter period.",
  };

  /** A body that never ends, and how much of it was taken. */
  function endless() {
    let taken = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          taken += 100_000;
          controller.enqueue(new Uint8Array(100_000));
        },
      },
      { highWaterMark: 0 },
    );
    return { body, taken: () => taken };
  }

  const request = async (w: World, headers: Record<string, string>, body: ReadableStream<Uint8Array>) => {
    const init = { method: "POST", headers: { ...withCookie, ...headers }, body, duplex: "half" } as RequestInit;
    return (await w.app.request("/api/import/preview", init)).json();
  };

  it("is refused by its declared size before any of it is read", async () => {
    const { body, taken } = endless();
    expect(await request(await world(), { "content-length": "6000000" }, body)).toEqual(TOO_BIG);
    expect(taken()).toBe(0);
  });

  it("is refused as soon as it passes the limit when it declares no size", async () => {
    const { body, taken } = endless();
    expect(await request(await world(), {}, body)).toEqual(TOO_BIG);
    expect(taken()).toBeLessThan(MAX_FILE_BYTES + 300_000);
  });

  it("counts the file alone: one of exactly 5 MB is read, and one byte more isn't", async () => {
    const w = await world();
    expect(await preview(w, new Uint8Array(MAX_FILE_BYTES))).toMatchObject({ kind: "unknown-format" });
    expect(await preview(w, new Uint8Array(MAX_FILE_BYTES + 1))).toEqual(TOO_BIG);
  });

  it("gets its answer over a real connection too", async () => {
    // The server's port is only known once it listens, and the app checks Host against its own: so Host is the app's.
    const { app } = await world();
    const server = await listenOnLoopback(
      {
        fetch: (req: Request) => {
          const headers = new Headers(req.headers);
          for (const [name, value] of Object.entries(withCookie)) headers.set(name, value);
          return app.fetch(new Request(req, { headers }));
        },
      },
      0,
    );
    try {
      const { port } = server.address() as { port: number };
      const body = form(new Uint8Array(20_000_000));
      const res = await fetch(`http://127.0.0.1:${port}/api/import/preview`, { method: "POST", body });
      expect(await res.json()).toEqual(TOO_BIG);
    } finally {
      server.close();
    }
  });
});

describe("it only reads", () => {
  it("calls no method that writes, with the record in either place", async () => {
    const w = await world();
    const called: string[] = [];
    const forbid = (port: object, methods: Record<string, "read" | "write">) => {
      for (const [name, does] of Object.entries(methods))
        if (does === "write")
          Object.assign(port, {
            [name]: async () => {
              called.push(name);
              throw new Error(`${name} was called`);
            },
          });
    };
    const guard = () => {
      for (const sheets of [w.finance, w.tool]) forbid(sheets, SHEETS_METHODS);
      forbid(w.fakes.drive, DRIVE_METHODS);
      forbid(w.fakes.gmail, GMAIL_METHODS);
    };
    guard();
    expect((await ready(w, csv(...ALL))).counts.new).toBe(4);
    w.tool.tabs.push({ ...w.finance.tab(LEDGER_TAB), sheetId: 99 });
    expect((await ready(w, csv(...ALL))).counts.new).toBe(4);
    expect(called).toEqual([]);
  });

  it("answers while support's run holds the lock, and leaves the lock as it is", async () => {
    const w = await world();
    plantSupportRun(w.fakes);
    const held = lockRecord(w.fakes);
    expect((await ready(w, csv(...ALL))).counts.new).toBe(4);
    expect(lockRecord(w.fakes)).toEqual(held);
  });

  it("answers while this app's own run is going, which then finishes", async () => {
    const w = await world();
    w.finance.tab(SEPTEMBER).grid[1]![3] = cell("Bank Fees");
    const [reached, go] = [gate(), gate()];
    const write = w.finance.writeCells.bind(w.finance);
    w.finance.writeCells = async (...args) => {
      reached.open();
      await go.opened;
      return write(...args);
    };
    const { runId } = (await (await post(w.app, "/api/runs", { kind: "mark-no-receipt" })).json()) as { runId: string };
    await reached.opened;
    expect((await ready(w, csv(...ALL))).counts.new).toBe(4);
    expect(((await (await get(w.app, "/api/runs/current")).json()) as RunView).state).toBe("running");
    go.open();
    expect((await events(w.app, runId)).at(-1)).toMatchObject({ type: "done", outcome: "finished" });
  });

  // The months refuse such a sheet. Alone and open, it would take January's lines.
  it("is refused when the one open sheet has a month tab from another year", async () => {
    const w = await world();
    await w.finance.addMonth("(1) January 2027", []);
    // The folders are there, so nothing else would stop it.
    const january = monthFolderPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), 2027, 1);
    w.fakes.drive.addPath(january.slice(0, -1));
    const { status, body } = await send(w, form(csv(booking("04.01.2027", "EXAMPLE SHOP", -100))));
    const says = 'The finance sheet for 2026 has a month tab from 2027, "(1) January 2027". Call support.';
    expect([status, body]).toEqual([502, { error: says, problemId: expect.any(String) }]);
  });

  it("says why the import record couldn't be read and to try again, before and after the click, wherever it is", async () => {
    const lost = () => Object.assign(new Error(`socket hang up: EXAMPLE SHOP ${NAME}`), { code: "ECONNRESET" });
    const error = `${PROBLEM_WORDS["google-unreachable"].stuck} ${RECORD_UNREAD}`;
    for (const place of ["finance", "tool"] as const) {
      const w = await world();
      if (place === "tool") {
        drop(w.finance, LEDGER_TAB);
        await w.tool.addTab(LEDGER_TAB, record());
      }
      const { digest } = await ready(w, csv(...ALL));
      const readCells = w[place].readCells.bind(w[place]);
      w[place].readCells = async (title, range) => {
        if (title === LEDGER_TAB) throw lost();
        return readCells(title, range);
      };
      const unread = [502, { error, problemId: expect.any(String) }];
      const { status, body } = await send(w, form(csv(...ALL)));
      expect([status, body]).toEqual(unread);

      const again = form(csv(...ALL));
      again.set("digest", digest);
      const clicked = await w.app.request("/api/import", { method: "POST", headers: withCookie, body: again });
      expect([clicked.status, await clicked.json()]).toEqual(unread);
      expect(w.served.join("\n")).not.toMatch(/EXAMPLE|DE00/);
      w.served.length = 0;
      w[place].readCells = readCells;
      expect((await ready(w, csv(...ALL))).counts.new).toBe(4);
    }
  });

  it("still goes to support for an import record that makes no sense, in either place", async () => {
    for (const place of ["finance", "tool"] as const) {
      const w = await world();
      if (place === "tool") await w.tool.addTab(LEDGER_TAB, record());
      w[place].tab(LEDGER_TAB).grid = [[cell("typed over")]];
      expect(await preview(w, csv(...ALL))).toMatchObject({ kind: "record-not-ready", message: RECORD });
    }
  });

  it("doesn't call a file with nothing new unkept when Drive can't be read", async () => {
    const w = await world();
    expect(await ready(w, csv(OLD))).toMatchObject({ counts: { new: 0 }, kept: false });
    w.fakes.drive.findFolder = async () => Promise.reject(new Error(NAME));
    const { status, body } = await send(w, form(csv(OLD)));
    expect([status, body]).toEqual([502, { error: PREVIEW_FAILED, problemId: expect.any(String) }]);
  });

  it("keeps the file's text out of the answer, the server's log, the problem and its report when something fails", async () => {
    const w = await world();
    const read = w.finance.readCells.bind(w.finance);
    w.finance.readCells = async (title, range) => {
      if (title === SEPTEMBER) throw new TypeError(`EXAMPLE SHOP 12 ${NAME}`);
      return read(title, range);
    };
    const { status, body } = await send(w, form(csv(...ALL)));
    const { problemId } = body as Refused;
    expect([status, body]).toEqual([502, { error: PREVIEW_FAILED, problemId: expect.any(String) }]);
    expect(w.served).toEqual([
      expect.stringMatching(logLine(`POST /api/import/preview: read-failed \\(problem ${problemId}\\) TypeError`)),
    ]);
    const kept = w.ctx.problems.get(problemId!)!;
    expect(kept.raw).toBeUndefined();
    const stuck = await (await get(w.app, `/api/problems/${problemId}`)).text();
    const report = await (await post(w.app, "/api/problems/report/preview", { problemId, words: "" })).text();
    expect(JSON.stringify(kept) + stuck + report).not.toMatch(/EXAMPLE SHOP|DE00/);
    expect(JSON.parse(stuck) as StuckView).toMatchObject({
      title: "The bank export couldn't be checked",
      kept: "Nothing was changed.",
      canStartAgain: false,
    });
  });
});
