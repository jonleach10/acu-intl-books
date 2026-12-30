import { describe, expect, it } from "vitest";
import { monthFolderPath, resolveDriveTarget, type SpreadsheetTarget } from "../src/shared/config";
import { FINANCE_SHEETS_TAB, readFinanceSheets } from "../src/shared/finance-sheets/list";
import { type CellInfo, EMPTY_CELL } from "../src/shared/google/sheets";
import { programFromSettings } from "../src/shared/program";
import { readSettings, SETTINGS_TAB } from "../src/shared/settings";
import { withLog } from "../src/shared/write-path/run";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { planTidy } from "../src/tools/tidy-duplicates/plan";
import {
  type TidyFolder,
  type TidyOptions,
  type TidyOutcome,
  type TidyPorts,
  runTidyDuplicates,
  tidyPorts,
  tidyReportName,
  tidySummaryLine,
  tidyTargetPath,
} from "../src/tools/tidy-duplicates/run";
import { scanDuplicates } from "../src/tools/duplicate-scan/scan";
import { asideFolders } from "../src/tools/receipts-inbox/drive-scan-store";
import { fillSettings } from "./helpers/settings";
import { DEMO_PERSON, DEMO_PROGRAM, DEMO_RUN, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";

const cell = (text: string): CellInfo => ({ text, links: [], chipUris: [], numberValue: null });
const chip = (uri: string): CellInfo => ({ text: "", links: [], chipUris: [uri], numberValue: null });
const HEADER = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"].map((t) => cell(t));
const row = (date: string, vendor: string, amount: string, receipt: CellInfo = EMPTY_CELL): CellInfo[] => [
  cell(date),
  cell(vendor),
  cell(amount),
  EMPTY_CELL,
  EMPTY_CELL,
  receipt,
];
const view = (id: string) => `https://drive.google.com/file/d/${id}/view`;

const folder = (month: number, files: TidyFolder["files"]): TidyFolder => ({
  path: `2026/(${month}) Month 2026`,
  year: 2026,
  month,
  files,
  folderId: `dir${month}`,
});

class Fake {
  moves: { fileId: string; from: string; to: string; name: string }[] = [];
  targetCalls = 0;
  failFile: string | null = null;
  /** Names already in the Duplicates folder. */
  inTarget: string[] = [];
  constructor(
    public folders: TidyFolder[],
    public rows: CellInfo[][] = [],
  ) {}

  ports(): TidyPorts {
    return {
      listFolders: async () => this.folders,
      readTabs: async () => [{ title: "(6) June 2026", cells: [HEADER, ...this.rows] }],
      loadManifest: () => null,
      ensureTargetFolder: async () => {
        this.targetCalls++;
        return "dupes";
      },
      targetNames: async () => this.inTarget,
      moveFile: async (fileId, opts) => {
        if (fileId === this.failFile) throw new Error("Drive is down");
        this.moves.push({ fileId, ...opts });
      },
    };
  }
}

const text = (out: TidyOutcome) => out.report().toString();

const OPTS: TidyOptions = {
  year: 2026,
  dryRun: false,
  sheetLabel: "test copy",
  driveLabel: "test folder",
  isProduction: false,
  targetPath: ["2026", "Test", "Duplicates"],
  today: "2026-10-27",
};

const kept = { id: "f1", name: "Brotmuster_€33.30_11.06.2026.pdf", md5Checksum: "aaa" };
const copy = { id: "f2", name: "Brotmuster_€33.30_11.06.2026(2).pdf", md5Checksum: "aaa" };

describe("planTidy", () => {
  it("plans every unlinked copy of a group with exactly one linked copy, never the linked one", () => {
    const folders = [
      folder(6, [kept, copy]),
      folder(7, [{ id: "f3", name: "Brotmuster_€33.30_11.06.2026(3).pdf", md5Checksum: "aaa" }]),
    ];
    const tabs = [
      { title: "(6) June 2026", cells: [HEADER, row("11.06.2026", "Brotmuster", "-€33.30", chip(view("f1")))] },
    ];
    const plan = planTidy(scanDuplicates(folders, tabs));
    expect(plan.moves.map((m) => m.fileId)).toEqual(["f2", "f3"]);
    expect(plan.moves[0]).toMatchObject({ folder: "2026/(6) Month 2026", name: copy.name, keptName: kept.name });
    expect(plan.skipped).toEqual([]);
  });

  it("skips a group with no linked copy and a group with two, and lists them", () => {
    const folders = [
      folder(6, [
        kept,
        copy,
        { id: "g1", name: "A.pdf", md5Checksum: "bbb" },
        { id: "g2", name: "A(2).pdf", md5Checksum: "bbb" },
      ]),
    ];
    const tabs = [
      {
        title: "(6) June 2026",
        cells: [
          HEADER,
          row("11.06.2026", "Brotmuster", "-€33.30", chip(view("f1"))),
          row("05.06.2026", "A", "-€1.00", chip(view("g1"))),
          row("05.06.2026", "A", "-€1.00", chip(view("g2"))),
        ],
      },
    ];
    const plan = planTidy(scanDuplicates(folders, tabs));
    expect(plan.moves.map((m) => m.fileId)).toEqual(["f2"]);
    expect(plan.skipped).toHaveLength(1);
    expect(plan.skipped[0]).toMatchObject({ reason: "several-linked-copies" });

    const none = planTidy(scanDuplicates([folder(6, [kept, copy])], []));
    expect(none.moves).toEqual([]);
    expect(none.skipped[0]).toMatchObject({ reason: "no-linked-copy" });
  });

  it("does not move a spare that only shares an amount and date, and lists it", () => {
    const spare = { id: "s1", name: "Brotmuster_€33.30_11.06.2026(9).pdf", md5Checksum: "zzz" };
    const folders = [folder(6, [kept, spare])];
    const tabs = [
      { title: "(6) June 2026", cells: [HEADER, row("11.06.2026", "Brotmuster", "-€33.30", chip(view("f1")))] },
    ];
    const plan = planTidy(scanDuplicates(folders, tabs));
    expect(plan.moves).toEqual([]);
    expect(plan.spares.map((s) => s.id)).toEqual(["s1"]);
  });
});

describe("runTidyDuplicates", () => {
  const tabRows = [row("11.06.2026", "Brotmuster", "-€33.30", chip(view("f1")))];

  it("moves each copy to the Duplicates folder under its own name and builds the report", async () => {
    const fake = new Fake([folder(6, [kept, copy])], tabRows);
    const out = await runTidyDuplicates(fake.ports(), OPTS);
    expect(fake.moves).toEqual([{ fileId: "f2", from: "dir6", to: "dupes", name: copy.name }]);
    expect(out.outcomes).toEqual([{ fileId: "f2", status: "moved" }]);
    expect(text(out)).toContain(copy.name);
    expect(text(out)).toContain("never deleted");
  });

  it("marks a copy whose name is already in the Duplicates folder with (2), (3)", async () => {
    const fake = new Fake([folder(6, [kept, copy])], tabRows);
    fake.inTarget = [copy.name, "Brotmuster_€33.30_11.06.2026(2) (2).pdf"];
    const out = await runTidyDuplicates(fake.ports(), OPTS);
    expect(fake.moves).toEqual([
      { fileId: "f2", from: "dir6", to: "dupes", name: "Brotmuster_€33.30_11.06.2026(2) (3).pdf" },
    ]);
    expect(out.outcomes).toEqual([
      { fileId: "f2", status: "moved", movedAs: "Brotmuster_€33.30_11.06.2026(2) (3).pdf" },
    ]);
    expect(text(out)).toContain("moved as Brotmuster_€33.30_11.06.2026(2) (3).pdf");
  });

  it("marks the second of two copies with the same name moved in one run", async () => {
    const twin = { id: "f3", name: copy.name, md5Checksum: "aaa" };
    const fake = new Fake([folder(6, [kept, copy]), folder(7, [twin])], tabRows);
    await runTidyDuplicates(fake.ports(), OPTS);
    expect(fake.moves.map((m) => m.name)).toEqual([copy.name, "Brotmuster_€33.30_11.06.2026(2) (2).pdf"]);
  });

  it("a dry run shows the marked name it would use", async () => {
    const fake = new Fake([folder(6, [kept, copy])], tabRows);
    fake.inTarget = [copy.name];
    const out = await runTidyDuplicates(fake.ports(), { ...OPTS, dryRun: true });
    expect(fake.moves).toEqual([]);
    expect(fake.targetCalls).toBe(0);
    expect(text(out)).toContain("would move as Brotmuster_€33.30_11.06.2026(2) (2).pdf");
  });

  it("a dry run moves nothing, creates no folder, and still lists every move", async () => {
    const fake = new Fake([folder(6, [kept, copy])], tabRows);
    const out = await runTidyDuplicates(fake.ports(), { ...OPTS, dryRun: true });
    expect(fake.moves).toEqual([]);
    expect(fake.targetCalls).toBe(0);
    expect(text(out)).toContain("would move");
  });

  it("continues after a failed move and reports it", async () => {
    const third = { id: "f3", name: "Brotmuster_€33.30_11.06.2026(3).pdf", md5Checksum: "aaa" };
    const fake = new Fake([folder(6, [kept, copy, third])], tabRows);
    fake.failFile = "f2";
    const out = await runTidyDuplicates(fake.ports(), OPTS);
    expect(fake.moves.map((m) => m.fileId)).toEqual(["f3"]);
    expect(out.outcomes.map((o) => o.status)).toEqual(["failed", "moved"]);
    expect(text(out)).toContain("failed: Drive is down");
  });

  it("does nothing, and creates no folder, when there is no group to tidy", async () => {
    const fake = new Fake([folder(6, [kept])], tabRows);
    const out = await runTidyDuplicates(fake.ports(), OPTS);
    expect(fake.targetCalls).toBe(0);
    expect(out.plan.moves).toEqual([]);
  });

  it("lists spares in the report without moving them", async () => {
    const spare = { id: "s1", name: "Brotmuster_€33.30_11.06.2026(9).pdf", md5Checksum: "zzz" };
    const fake = new Fake([folder(6, [kept, spare])], tabRows);
    const out = await runTidyDuplicates(fake.ports(), OPTS);
    expect(fake.moves).toEqual([]);
    expect(text(out)).toContain("Spare copies");
    expect(text(out)).toContain(spare.name);
  });

  it("opens the report with a Summary of counts before the moves: would move, failed, groups skipped, spares", async () => {
    const spare = { id: "s1", name: "Brotmuster_€33.30_11.06.2026(9).pdf", md5Checksum: "zzz" };
    const fake = new Fake([folder(6, [kept, copy, spare])], tabRows);
    const out = await runTidyDuplicates(fake.ports(), { ...OPTS, dryRun: true });
    expect(text(out)).toContain(
      [
        "## Summary",
        "",
        "| Item | Count |",
        "| --- | --- |",
        "| Would move | 1 |",
        "| Failed | 0 |",
        "| Groups skipped | 0 |",
        "| Spare copies | 2 |",
      ].join("\n"),
    );
    expect(text(out).indexOf("## Summary")).toBeLessThan(text(out).indexOf("## Would move"));
  });

  it("counts moved and failed copies apart in the Summary of a live run", async () => {
    const third = { id: "f3", name: "Brotmuster_€33.30_11.06.2026(3).pdf", md5Checksum: "aaa" };
    const fake = new Fake([folder(6, [kept, copy, third])], tabRows);
    fake.failFile = "f2";
    const out = await runTidyDuplicates(fake.ports(), OPTS);
    expect(text(out)).toContain("| Moved | 1 |\n| Failed | 1 |");
  });

  it("says its counts in one line, for the console and the log's run finished row", async () => {
    const third = { id: "f3", name: "Brotmuster_€33.30_11.06.2026(3).pdf", md5Checksum: "aaa" };
    const fake = new Fake([folder(6, [kept, copy, third])], tabRows);
    fake.failFile = "f2";
    const out = await runTidyDuplicates(fake.ports(), OPTS);
    expect(tidySummaryLine(out, false)).toBe("Moved 1; 1 failed; 0 groups skipped; 2 spares listed");
    const dry = await runTidyDuplicates(new Fake([folder(6, [kept, copy])], tabRows).ports(), {
      ...OPTS,
      dryRun: true,
    });
    expect(tidySummaryLine(dry, true)).toBe("Would move 1; 0 failed; 0 groups skipped; 1 spare listed");
  });
});

describe("the Duplicates folder's name", () => {
  const TARGET = resolveDriveTarget(DEMO_PROGRAM, {});
  const JUNE = monthFolderPath(DEMO_PROGRAM, TARGET, 2026, 6);
  const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };

  /** The tool's fakes: a tool spreadsheet whose Settings hold this Duplicates folder. */
  async function withSettings(folder: string) {
    const fakes = fakePorts(DEMO_PROGRAM);
    const { tool } = await toolSpreadsheetIn(fakes);
    await fillSettings(fakes, tool.id, DEMO_PROGRAM, { "Duplicates folder": folder });
    return { fakes, tool, openTool: () => fakes.openSheets(tool) };
  }

  it.each(["Old copies", "Duplicates"])("is the app's for the same Settings: %s", async (name) => {
    const { fakes, tool, openTool } = await withSettings(name);
    const settings = readSettings(await fakes.sheet(tool.id).readCells(SETTINGS_TAB));
    const list = readFinanceSheets(await fakes.sheet(tool.id).readCells(FINANCE_SHEETS_TAB));
    const app = programFromSettings(settings, DEMO_PROGRAM, tool, list);

    const targetPath = await tidyTargetPath(DEMO_PROGRAM, TARGET, openTool);

    expect(targetPath(2026)).toEqual([...JUNE.slice(0, -1), name]);
    expect(targetPath(2026)).toEqual(asideFolders(app, TARGET, 2026).duplicates);
  });

  it("is where the run looks for taken names, moves the copy and says it did", async () => {
    const { fakes, openTool } = await withSettings("Old copies");
    const june = fakes.drive.addPath(JUNE);
    fakes.drive.addScan(june, "f1", kept.name, "aaa");
    fakes.drive.addScan(june, "f2", copy.name, "aaa");
    const old = fakes.drive.addPath([...JUNE.slice(0, -1), "Old copies"]);
    fakes.drive.addScan(old, "d1", copy.name, "bbb");
    await fakes
      .sheet(FINANCE.id)
      .addTab("(6) June 2026", [HEADER, row("11.06.2026", "Brotmuster", "-€33.30", chip(view("f1")))]);
    const targetPath = await tidyTargetPath(DEMO_PROGRAM, TARGET, openTool);
    const ports = tidyPorts({
      drive: await fakes.openDrive(),
      sheets: await fakes.openSheets(FINANCE),
      monthPath: (y, m) => monthFolderPath(DEMO_PROGRAM, TARGET, y, m),
      targetPath,
      loadManifest: () => null,
    });

    const out = await runTidyDuplicates(ports, { ...OPTS, targetPath: targetPath(2026) });

    expect(out.outcomes).toEqual([
      { fileId: "f2", status: "moved", movedAs: "Brotmuster_€33.30_11.06.2026(2) (2).pdf" },
    ]);
    expect(fakes.drive.moves.map((m) => m.opts.to)).toEqual([old]);
    expect(fakes.drive.folders.some((f) => f.name === "Duplicates")).toBe(false);
    expect(text(out)).toContain("/ Old copies.");
  });

  it("is the built-in one when config.json names no tool spreadsheet", async () => {
    const targetPath = await tidyTargetPath(DEMO_PROGRAM, TARGET, undefined);
    expect(targetPath(2026)).toEqual([...JUNE.slice(0, -1), "Duplicates"]);
  });

  it("isn't guessed: Settings that leave it blank, or no Settings tab, stop the run", async () => {
    const { fakes, tool, openTool } = await withSettings("");
    const refused = /Settings don't give one name for the Duplicates folder\. Nothing was moved/;
    await expect(tidyTargetPath(DEMO_PROGRAM, TARGET, openTool)).rejects.toThrow(refused);
    const sheet = fakes.sheet(tool.id);
    sheet.tabs = sheet.tabs.filter((t) => t.title !== SETTINGS_TAB);
    await expect(tidyTargetPath(DEMO_PROGRAM, TARGET, openTool)).rejects.toThrow(refused);
  });
});

describe("tidyReportName", () => {
  it("names the report by date, marks a dry run and the test copy, and numbers a name already taken", () => {
    const none = () => false;
    expect(tidyReportName("2026-10-27", { dryRun: false, testCopy: true }, none)).toBe(
      "tidy-duplicates-2026-10-27-test-copy.md",
    );
    expect(tidyReportName("2026-10-27", { dryRun: true, testCopy: false }, none)).toBe(
      "tidy-duplicates-2026-10-27-dry-run.md",
    );
    const taken = new Set(["tidy-duplicates-2026-10-27-test-copy.md"]);
    expect(tidyReportName("2026-10-27", { dryRun: false, testCopy: true }, (n) => taken.has(n))).toBe(
      "tidy-duplicates-2026-10-27-test-copy-2.md",
    );
  });
});

describe("runTidyDuplicates on the write path (#52c)", () => {
  const TEST_COPY: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
  const YEAR = "2026 Demo Finances";
  const JUNE = "(6) June 2026 Receipts";
  const DUPES = "Duplicates";

  /** A June folder with a linked receipt and two unlinked copies of it, and the run's ports on the logged fakes. */
  async function onThePath() {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    const june = fakes.drive.addPath([YEAR, JUNE]);
    fakes.drive.addScan(june, "f1", kept.name, "aaa");
    fakes.drive.addScan(june, "f2", copy.name, "aaa");
    fakes.drive.addScan(june, "f3", "Brotmuster_€33.30_11.06.2026(3).pdf", "aaa");
    await fakes.sheet(TEST_COPY.id).addTab("(6) June 2026", [HEADER, ...tabRows]);
    const logged = withLog(
      fakes,
      demoContext(tool, { via: "CLI tidy-duplicates", why: "Move unlinked duplicate copies" }),
    );
    const ports: TidyPorts = {
      ...tidyPorts({
        drive: await logged.openDrive(),
        sheets: await logged.openSheets(TEST_COPY),
        monthPath: (y, m) => (m === 6 ? [`${y} Demo Finances`, JUNE] : [`${y} Demo Finances`, `(${m}) Month`]),
        targetPath: (y) => [`${y} Demo Finances`, DUPES],
        loadManifest: () => null,
      }),
      keys: logged,
    };
    return { fakes, toolFolder, june, logged, ports };
  }
  const tabRows = [row("11.06.2026", "Brotmuster", "-€33.30", chip(view("f1")))];
  const opts = { ...OPTS, targetPath: ["2026 Demo Finances", DUPES] };

  it("logs the Duplicates folder it makes as its own Change, then each move as its own, before Drive moves it", async () => {
    const { fakes, toolFolder, june, ports } = await onThePath();

    const out = await runTidyDuplicates(ports, opts);

    expect(out.outcomes.map((o) => o.status)).toEqual(["moved", "moved"]);
    const year = (await fakes.drive.findFolder(fakes.drive.driveId, YEAR))!;
    const dupes = (await fakes.drive.findFolder(year, DUPES))!;
    const rows = (await logRows(fakes, toolFolder)).filter((r) => r.Kind !== "log made");
    expect(rows.map((r) => [r.Kind, r.What, r["Old value"], r["New value"], r.From, r.To, r.Change, r.Why])).toEqual([
      [
        "folder made",
        `${DUPES} (${dupes})`,
        "",
        "",
        "",
        `${YEAR} [${year}]`,
        `${DEMO_RUN}-1`,
        "Move unlinked duplicate copies",
      ],
      [
        "file moved",
        `${copy.name} (f2)`,
        copy.name,
        copy.name,
        `${YEAR} / ${JUNE} [${june}]`,
        `${YEAR} / ${DUPES} [${dupes}]`,
        `${DEMO_RUN}-2`,
        "A copy of a receipt already on the sheet",
      ],
      [
        "file moved",
        "Brotmuster_€33.30_11.06.2026(3).pdf (f3)",
        "Brotmuster_€33.30_11.06.2026(3).pdf",
        "Brotmuster_€33.30_11.06.2026(3).pdf",
        `${YEAR} / ${JUNE} [${june}]`,
        `${YEAR} / ${DUPES} [${dupes}]`,
        `${DEMO_RUN}-3`,
        "A copy of a receipt already on the sheet",
      ],
    ]);
    expect(fakes.drive.moves.map((m) => [m.fileId, m.opts.to])).toEqual([
      ["f2", dupes],
      ["f3", dupes],
    ]);
  });

  it("moves a copy out of the folder it is in when the month has two (#683)", async () => {
    const { fakes, june, ports } = await onThePath();
    const { parentId, name } = fakes.drive.folders.find((f) => f.id === june)!;
    const newer = await fakes.drive.createFolder(parentId, name);
    fakes.drive.addScan(newer, "f4", "Brotmuster_€33.30_11.06.2026(4).pdf", "aaa");
    const out = await runTidyDuplicates(ports, opts);
    expect(out.outcomes.map((o) => o.status)).toEqual(["moved", "moved", "moved"]);
    expect(fakes.drive.moves.map((m) => [m.fileId, m.opts.from])).toEqual([
      ["f2", june],
      ["f3", june],
      ["f4", newer],
    ]);
  });

  it("moves into the older of two Duplicates folders, and names count in both", async () => {
    const { fakes, ports } = await onThePath();
    const older = fakes.drive.addPath([YEAR, DUPES]);
    const { parentId } = fakes.drive.folders.find((f) => f.id === older)!;
    fakes.drive.addScan(await fakes.drive.createFolder(parentId, DUPES), "d1", copy.name, "bbb");
    const out = await runTidyDuplicates(ports, opts);
    expect(out.outcomes.map((o) => [o.status, o.movedAs !== undefined])).toEqual([
      ["moved", true],
      ["moved", false],
    ]);
    expect(fakes.drive.moves.map((m) => m.opts.to)).toEqual([older, older]);
  });

  it("moves nothing when the log can't be appended to, and lists each move as failed", async () => {
    const { fakes, toolFolder, logged, ports } = await onThePath();
    await logged.start();
    fakes.sheet((await fakes.drive.findSpreadsheet(toolFolder, "Log 2026"))!).throwOnBatch = new Error(
      "Sheets is down",
    );

    const out = await runTidyDuplicates(ports, opts);

    expect(fakes.drive.moves).toEqual([]);
    expect(out.outcomes.map((o) => [o.status, o.error])).toEqual([
      ["failed", "Sheets is down"],
      ["failed", "Sheets is down"],
    ]);
  });

  it("in a dry run makes no folder, moves nothing and logs nothing", async () => {
    const { fakes, toolFolder, ports } = await onThePath();
    const folders = fakes.drive.folders.length;

    const out = await runTidyDuplicates(ports, { ...opts, dryRun: true });

    expect(out.outcomes.map((o) => o.status)).toEqual(["would-move", "would-move"]);
    expect(fakes.drive.folders).toHaveLength(folders);
    expect(fakes.drive.moves).toEqual([]);
    expect(await logRows(fakes, toolFolder)).toEqual([]);
  });

  it("ends the report's Summary with the log's rows, keeping every row before them", async () => {
    const out = await runTidyDuplicates(new Fake([folder(6, [kept, copy])], tabRows).ports(), OPTS);

    const report = out
      .report([
        ["Log rows", 5],
        ["Refused (filled cell)", 0],
      ])
      .toString();

    expect(report).toContain("| Spare copies | 1 |\n| Log rows | 5 |\n| Refused (filled cell) | 0 |\n");
    expect(out.report().toString()).not.toContain("Log rows");
  });
});
