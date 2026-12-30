// Keeping the bank's file in Drive, the import's step before its rows: on the fakes through the write path, and on the
// real Google wrappers over the Google stand-in. The whole run is app-import-run.test.ts's.
// Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";
import { OAuth2Client } from "google-auth-library";
import { describe, expect, it } from "vitest";
import type { ImportPreview, UndoPreview } from "../src/app/api";
import type { FakeInboxDrive } from "../src/sandbox/fakes/drive";
import type { FakePorts } from "../src/sandbox/fakes/ports";
import { type DriveTarget, resolveDriveTarget } from "../src/shared/config";
import { importWhy } from "../src/shared/log/import-why";
import { PlainError } from "../src/shared/plain-error";
import type { Ports } from "../src/shared/ports";
import { errorText } from "../src/shared/problem-report/frames";
import { codeOf } from "../src/shared/problem-report/classify";
import type { Program } from "../src/shared/program";
import { realPorts } from "../src/shared/real-ports";
import { type LoggedPorts, withLog } from "../src/shared/write-path/run";
import { KEEP_FAILED, keepExport, type KeptExport } from "../src/tools/import-bank-statement/keep-export";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { importFromApp } from "../src/tools/import-bank-statement/run";
import { startGoogleStandIn } from "./google-stand-in";
import { get, PROGRAM, readLog } from "./helpers/app-context";
import {
  ACCOUNT,
  ALL,
  booking,
  csv,
  FINANCE_TARGET,
  form,
  NAME,
  PENDING,
  record,
  SHOP,
  TOOL_TARGET,
  UNKNOWN,
  withCookie,
  type World,
  world,
} from "./helpers/bank-import";
import { demoContext, logRows } from "./helpers/log-rows";
import { REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const FOLDER = "Bank exports";
const KEEPS: Program = { ...PROGRAM, bankStatementsFolder: FOLDER };
const TEST_COPY = resolveDriveTarget(KEEPS, {});
const MASKED = "DE…0000_EUR_31-10-2026_0930.csv";
const NOW = new Date("2026-11-02T09:00:00.000Z");
const LATER = new Date("2026-11-02T10:00:00.000Z");
const text = (s: string): Uint8Array => new TextEncoder().encode(s);

interface Try {
  name?: string;
  program?: Program;
  target?: DriveTarget;
  now?: Date;
  shouldStop?: () => boolean;
}

/** One run's ports, logged beside the tool spreadsheet. */
const runOn = (ports: Ports, now = NOW): LoggedPorts =>
  withLog(
    { ...ports, now: () => now },
    {
      ...demoContext(TOOL_TARGET, { via: "app", summarise: [LEDGER_TAB] }),
      // A run's own ID, as each run has one.
      run: `20261102-${String(now.getUTCHours()).padStart(2, "0")}0000-a1b2c3`,
    },
  );

async function keep(ports: Ports, file: string | Uint8Array, over: Try = {}): Promise<KeptExport> {
  const { name = NAME, program = KEEPS, target = TEST_COPY, now = NOW, shouldStop = () => false } = over;
  const run = runOn(ports, now);
  const bytes = typeof file === "string" ? text(file) : file;
  return keepExport(
    { drive: await run.openDrive(), keys: run, shouldStop },
    { file: { name, bytes }, program, target, now },
  );
}

/** What a try that failed threw. */
async function failure(going: Promise<unknown>): Promise<Error> {
  try {
    await going;
  } catch (err) {
    return err as Error;
  }
  throw new Error("It didn't fail");
}

/** Each file kept, as its folder path and name. */
function keptIn(drive: FakeInboxDrive): string[] {
  const pathOf = (id: string): string[] => {
    const folder = drive.folders.find((f) => f.id === id);
    return folder ? [...pathOf(folder.parentId), folder.name] : [];
  };
  return drive.files.filter((f) => f.mimeType === "text/csv").map((f) => [...pathOf(f.folderId), f.name].join(" / "));
}
const IN_TEST = `2026 Demo Finances / Demo test / ${FOLDER}`;
const foldersMade = (drive: FakeInboxDrive) => drive.folders.filter((f) => f.name === FOLDER).length;

describe("keeping the bank's file", () => {
  it("puts it in the test folder's Bank statements folder, named by Settings, under its masked name", async () => {
    const { fakes } = await world();
    const result = await keep(fakes, csv(...ALL));
    expect(result).toEqual({ kept: 1, line: `${FOLDER}: ${MASKED} added` });
    expect(keptIn(fakes.drive)).toEqual([`${IN_TEST} / ${MASKED}`]);
  });

  it("puts it beside the month folders in production", async () => {
    const { fakes } = await world();
    await keep(fakes, csv(...ALL), { target: { testFolder: null, isProduction: true, label: "PRODUCTION" } });
    expect(keptIn(fakes.drive)).toEqual([`2026 Demo Finances / ${FOLDER} / ${MASKED}`]);
  });

  it("goes by the year of the last booking date, whatever the order and the day it is", async () => {
    const { fakes } = await world();
    fakes.drive.addPath(["2027 Demo Finances", "Demo test"]);
    const over = [booking("30.12.2026", "EXAMPLE SHOP", -100), booking("04.01.2027", "EXAMPLE SHOP", -200), PENDING];
    await keep(fakes, csv(...over));
    await keep(fakes, csv(SHOP), { now: new Date("2027-01-05T09:00:00.000Z") });
    expect(keptIn(fakes.drive)).toEqual([
      `2027 Demo Finances / Demo test / ${FOLDER} / ${MASKED}`,
      `${IN_TEST} / ${MASKED}`,
    ]);
  });

  it("adds a file whose content is there already no second time, whatever it's called", async () => {
    const { fakes } = await world();
    await keep(fakes, csv(...ALL));
    expect(await keep(fakes, csv(...ALL), { now: LATER })).toEqual({
      kept: 0,
      line: `${FOLDER}: This file is already there, as ${MASKED}`,
    });
    expect((await keep(fakes, csv(...ALL), { name: "Download.csv", now: LATER })).kept).toBe(0);
    expect(fakes.drive.uploads).toHaveLength(1);
  });

  it("gives another file of the same name (2), then (3)", async () => {
    const { fakes } = await world();
    for (const rows of [[SHOP], [UNKNOWN], [SHOP, UNKNOWN]]) await keep(fakes, csv(...rows));
    expect(fakes.drive.uploads.map((u) => u.name)).toEqual([
      MASKED,
      "DE…0000_EUR_31-10-2026_0930 (2).csv",
      "DE…0000_EUR_31-10-2026_0930 (3).csv",
    ]);
    await keep(fakes, csv(PENDING, SHOP), { name: "Export" });
    await keep(fakes, csv(PENDING, UNKNOWN), { name: "Export" });
    expect(fakes.drive.uploads.slice(3).map((u) => u.name)).toEqual(["Export", "Export (2)"]);
  });

  it.each([
    ["an IBAN in small letters", `${ACCOUNT.toLowerCase()}_eur.csv`, "DE…0000_EUR.CSV"],
    ["an account number alone", "Export_0000123456.csv", "Export_….csv"],
  ])("masks %s in the name", async (_, name, masked) => {
    const { fakes } = await world();
    await keep(fakes, csv(SHOP), { name });
    expect(fakes.drive.uploads.map((u) => u.name)).toEqual([masked]);
  });
});

describe("in the log", () => {
  /** The file kept and its rows imported in one run, with the record in the tool spreadsheet, as the run will do it. */
  async function keepAndImport(w: World, file: string, name = NAME) {
    const run = runOn(w.fakes);
    const aliases = { vendors: [], credits: [], creditDefault: "Other income" };
    await keepExport(
      { drive: await run.openDrive(), keys: run, shouldStop: () => false },
      { file: { name, bytes: text(file) }, program: KEEPS, target: TEST_COPY, now: NOW },
    );
    const result = await importFromApp(
      {
        sheets: await run.openSheets(FINANCE_TARGET),
        tool: {
          sheets: await run.openSheets(TOOL_TARGET),
          otherFinanceSheets: [],
          readLogs: async (years) => new Map(years.map((y) => [y, null])),
        },
        keys: run,
        shouldStop: () => false,
        confirm: () => true,
        onAdded: () => {},
      },
      { fileName: name, text: file, aliases, program: KEEPS, target: FINANCE_TARGET, now: NOW },
    );
    expect(result.fatal).toBeNull();
    return result;
  }

  async function withToolRecord(): Promise<World> {
    const w = await world();
    w.finance.tabs = w.finance.tabs.filter((t) => t.title !== LEDGER_TAB);
    await w.tool.addTab(LEDGER_TAB, record());
    return w;
  }

  it.each([NAME, "Export_0000123456.csv"])(
    "the folder, the file, the rows and the record are one change, under the record's own name: %s",
    async (name) => {
      const w = await withToolRecord();
      await keepAndImport(w, csv(...ALL), name);
      const { runs } = await readLog(w.fakes, w.toolFolder);
      expect(runs[0]!.changes).toHaveLength(1);
      const [change] = runs[0]!.changes;
      const kinds = change!.rows.map((r) => r.kind);
      expect(kinds.slice(0, 3)).toEqual(["folder made", "file uploaded", "row added"]);
      expect(new Set(kinds.slice(3))).toEqual(new Set(["row added", "tab added"]));

      const [uploaded] = w.fakes.drive.uploads;
      const lines = w.tool.tab(LEDGER_TAB).grid.slice(4);
      const inRecord = lines.map((r) => r[LEDGER_HEADER.indexOf("Source")]!.text);
      expect(new Set(inRecord)).toEqual(new Set([uploaded!.name]));
      expect(change!.why).toBe(importWhy(uploaded!.name, NOW));
      const row = change!.rows.find((r) => r.kind === "file uploaded")!;
      expect([row.what, row.masked]).toEqual([`${uploaded!.name} (${uploaded!.id})`, false]);
    },
  );

  it("a file kept with no rows doesn't look like an import that stopped", async () => {
    const w = await withToolRecord();
    await keep(w.fakes, csv(...ALL));
    const res = await w.app.request("/api/import/preview", {
      method: "POST",
      headers: withCookie,
      body: form(csv(...ALL)),
    });
    expect(((await res.json()) as ImportPreview).state).toBe("ready");
  });

  it("undo leaves the file where it is, alone or with its rows", async () => {
    const undoOf = async (w: World) => {
      const { runs } = await readLog(w.fakes, w.toolFolder);
      const res = await get(w.app, `/api/undo/changes/${runs[0]!.changes[0]!.id}`);
      return (await res.json()) as UndoPreview;
    };
    const alone = await world();
    await keep(alone.fakes, csv(...ALL));
    expect(await undoOf(alone)).toMatchObject({
      undo: [],
      kept: [
        {
          what: `Added ${MASKED} to ${FOLDER}`,
          because: "Undo doesn't know the folder this was added to, so it stays there",
        },
      ],
    });
    const both = await withToolRecord();
    await keepAndImport(both, csv(SHOP));
    expect(await undoOf(both)).toMatchObject({
      undo: [],
      kept: [{ because: "Imported rows: Undo the import on its own" }],
    });
  });
});

describe("what isn't kept", () => {
  /** Fails with the sentence, and neither makes, adds nor logs anything. */
  async function refused(w: World, sentence: string, file: string, over: Try = {}) {
    const folders = w.fakes.drive.folders.length;
    const err = await failure(keep(w.fakes, file, over));
    expect(err).toBeInstanceOf(PlainError);
    expect(err.message).toBe(sentence);
    expect(w.fakes.drive.folders).toHaveLength(folders);
    expect(w.fakes.drive.uploads).toEqual([]);
    expect(await logRows(w.fakes, w.toolFolder)).toEqual([]);
  }

  it("a file for a year whose folder isn't there, or has no test folder", async () => {
    const w = await world();
    const file = csv(booking("04.01.2027", "EXAMPLE SHOP", -200));
    await refused(w, KEEP_FAILED.noFolder("2027 Demo Finances"), file);
    w.fakes.drive.addPath(["2027 Demo Finances"]);
    await refused(w, KEEP_FAILED.noFolder("Demo test"), file);
  });

  it("a file with no booked row, one for no folder in Settings, and one that isn't the program's bank's", async () => {
    const w = await world();
    await refused(w, KEEP_FAILED.noBookings, csv(PENDING));
    await refused(w, KEEP_FAILED.noSetting, csv(SHOP), { program: PROGRAM });
    await refused(w, KEEP_FAILED.failed, "Another;bank;file\n");
  });

  it("anything once the run lock may be lost: asked before the folder is made, and again before the file goes up", async () => {
    const w = await world();
    await refused(w, KEEP_FAILED.lockLost, csv(SHOP), { shouldStop: () => true });
    let asked = 0;
    const err = await failure(keep(w.fakes, csv(SHOP), { shouldStop: () => ++asked > 1 }));
    expect(err.message).toBe(KEEP_FAILED.lockLost);
    expect([foldersMade(w.fakes.drive), w.fakes.drive.uploads.length]).toEqual([1, 0]);
  });

  it("a copy that Drive says has other content", async () => {
    const { fakes } = await world();
    const upload = fakes.drive.upload.bind(fakes.drive);
    fakes.drive.upload = async (opts) => ({ ...(await upload(opts)), md5Checksum: "0".repeat(32) });
    expect((await failure(keep(fakes, csv(SHOP)))).message).toBe(KEEP_FAILED.changed);
  });
});

describe("when Google fails half-way, the next try doubles nothing", () => {
  const down = () => Object.assign(new Error("Backend error"), { status: 503 });
  /** Each way a try can break off, set up on the Drive. It gives back a call that puts the Drive right. */
  const BREAKS: [string, (drive: FakeInboxDrive) => () => void][] = [
    [
      "the folder isn't made",
      (drive) => {
        const { createFolder } = drive;
        drive.createFolder = async () => Promise.reject(down());
        return () => void (drive.createFolder = createFolder);
      },
    ],
    [
      "the folder is made and its answer lost",
      (drive) => {
        const createFolder = drive.createFolder.bind(drive);
        drive.createFolder = async (...args) => {
          await createFolder(...args);
          throw down();
        };
        return () => void (drive.createFolder = createFolder);
      },
    ],
    [
      "the folder is made and the upload refused",
      (drive) => {
        drive.failFolder = FOLDER;
        return () => void (drive.failFolder = null);
      },
    ],
    [
      "the file is up and its answer lost",
      (drive) => {
        const upload = drive.upload.bind(drive);
        drive.upload = async (opts) => {
          await upload(opts);
          throw down();
        };
        return () => void (drive.upload = upload);
      },
    ],
  ];

  it.each(BREAKS)("%s", async (_, breaks) => {
    const { fakes } = await world();
    const mend = breaks(fakes.drive);
    const err = await failure(keep(fakes, csv(...ALL)));
    expect(err).toBeInstanceOf(PlainError);
    expect(err.message).toBe(KEEP_FAILED.failed);
    mend();
    await keep(fakes, csv(...ALL), { now: LATER });
    expect(keptIn(fakes.drive)).toEqual([`${IN_TEST} / ${MASKED}`]);
    expect(foldersMade(fakes.drive)).toBe(1);
  });

  it("makes and adds nothing when the log can't take it", async () => {
    const w = await world();
    await keep(w.fakes, csv(SHOP));
    const log = await w.fakes.drive.findSpreadsheet(w.toolFolder, "Log 2026");
    w.fakes.sheet(log!).throwOnBatch = down();
    expect((await failure(keep(w.fakes, csv(UNKNOWN), { now: LATER }))).message).toBe(KEEP_FAILED.failed);
    expect(w.fakes.drive.uploads).toHaveLength(1);
  });
});

/** Text of the file: a counterparty, the account and a column of the bank's. */
const OF_THE_FILE = /EXAMPLE SHOP|DE00123456780000|EUR;|End-To-End/;

describe("the file's content", () => {
  it("is in Drive only: not on the disk, in the log, in what is said or in an error's text", async () => {
    const w = await world();
    expect(csv(...ALL)).toMatch(OF_THE_FILE);
    const said = await keep(w.fakes, csv(...ALL));
    w.fakes.drive.failFolder = FOLDER;
    const err = await failure(keep(w.fakes, csv(SHOP), { now: LATER }));

    expect(w.fakes.disk.files.size).toBe(0);
    for (const upload of w.fakes.drive.uploads) expect(upload).not.toHaveProperty("localPath");
    const rows = await logRows(w.fakes, w.toolFolder);
    expect(rows.filter((r) => r.Kind === "file uploaded")).toHaveLength(2);
    for (const out of [JSON.stringify(rows), JSON.stringify(said), errorText(err), inspect(err, { depth: 12 })])
      expect(out).not.toMatch(OF_THE_FILE);
  });
});

describe("on the real wrappers, over the stand-in", () => {
  const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
  auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });

  it("sends a file with a byte order mark and CRLF line ends as it is, and finds it again after a lost answer", async () => {
    const google = await startGoogleStandIn({ driveName: KEEPS.sharedDriveName });
    try {
      const { drive } = google;
      const toolFolder = drive.addPath(["2026 Demo Finances", "Demo test", "Demo tool (test copy)"]);
      drive.placeSpreadsheet(toolFolder, TOOL_TARGET.id, "Demo tool");
      const ports = realPorts(KEEPS, async () => auth, { google: google.target });
      const bytes = text(csv(booking("05.09.2026", "EXAMPLE SHOP MÜLLER", -1250)));
      expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      expect(Buffer.from(bytes).includes("\r\n")).toBe(true);

      const upload = drive.upload.bind(drive);
      drive.upload = async (opts) => {
        await upload(opts);
        drive.upload = upload;
        throw new Error("Internal error");
      };
      const err = await failure(keep(ports, bytes));
      expect(err.message).toBe(KEEP_FAILED.failed);
      expect(codeOf(err, "failed").code).toBe("google-unreachable");
      expect(errorText(err)).not.toMatch(OF_THE_FILE);
      expect(inspect(err, { depth: 12, maxStringLength: null })).not.toMatch(OF_THE_FILE);

      expect(await keep(ports, bytes, { now: LATER })).toMatchObject({ kept: 0 });
      expect(keptIn(drive)).toEqual([`${IN_TEST} / ${MASKED}`]);
      const { id } = drive.files.find((f) => f.name === MASKED)!;
      expect(Buffer.from(drive.bytes.get(id)!).equals(bytes)).toBe(true);
      const read = await (await ports.openDrive()).readBytes(id, 5_000);
      expect(Buffer.from(read).equals(bytes)).toBe(true);

      // Another content, so it goes up under the next name.
      expect(await keep(ports, csv(SHOP), { now: LATER })).toMatchObject({ kept: 1 });
      expect(keptIn(drive)).toHaveLength(2);
      const rows = await logRows(
        { drive, sheet: (id: string) => google.spreadsheets.sheet(id) } as FakePorts,
        toolFolder,
      );
      expect(rows.map((r) => r.Kind)).toEqual(["log made", "folder made", "file uploaded", "file uploaded"]);
      expect(google.refused).toEqual([]);
    } finally {
      await google.stop();
    }
  });
});

describe("what reaches it", () => {
  it("only the import's run keeps a file, and only it and two that read name the module", () => {
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    const naming = (text: string) =>
      files.filter((f) => !f.endsWith("/keep-export.ts") && readFileSync(join(REPO_ROOT, f), "utf8").includes(text));
    expect(naming("keepExport")).toEqual(["src/app/server/import-run.ts"]);
    // Finishing a stopped import only lists the folder.
    expect(naming("/keep-export")).toEqual([
      "src/app/server/finish-import-run.ts",
      "src/app/server/import-preview.ts",
      "src/app/server/import-run.ts",
    ]);
  });
});
