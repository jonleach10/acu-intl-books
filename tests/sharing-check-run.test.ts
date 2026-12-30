// The sharing check on the Drive port (#72, 72b; plan 72 §4.2, §4.6, §6): which places it reads for production and
// for the test copy, what it skips, its counts, and that it only ever reads. On FakeDrive with made-up accounts at
// example.org and made-up folder names and IDs.

import { describe, expect, it } from "vitest";
import { parseConfig, resolveDriveTarget, resolveSpreadsheet } from "../src/shared/config";
import type { PermissionInfo } from "../src/shared/google/drive";
import { SameFolderNameError } from "../src/shared/google-errors";
import { type Program, programFromConfig } from "../src/shared/program";
import { DRIVE_METHODS } from "../src/shared/write-path/drive";
import { FakeDrive } from "../src/sandbox/fakes/drive";
import { buildSharingReport, sharingCheckReport } from "../src/tools/sharing-check/report";
import { runSharingCheck, type SharingDrive, sharingSummaryLine } from "../src/tools/sharing-check/run";

const NOW = new Date("2026-11-20T10:00:00.000Z");
const ADMIN = "admin@example.org";
const SUPPORT = "support@example.org";

const program: Program = {
  ...programFromConfig(
    parseConfig({
      spreadsheetId: "sheet-prod",
      testSpreadsheetId: "sheet-test",
      sharedDriveName: "Example Drive",
      testDriveFolder: "Test copy",
      yearFolderTemplate: "{year} Finance",
      monthFolderTemplate: "{month} {year}",
      vendorName: "Example Shop",
      reportsDir: "/reports",
      receiptsInboxFolder: "Inbox",
      toolSpreadsheetId: "tool-prod",
      testToolSpreadsheetId: "tool-test",
    }),
  ),
  bankStatementsFolder: "Bank statements",
};
const production = resolveDriveTarget(program, { production: true });
const testCopy = resolveDriveTarget(program, { production: false });

function person(email: string, over: Partial<PermissionInfo> = {}): PermissionInfo {
  return {
    id: `perm-${email.split("@")[0]}`,
    type: "user",
    role: "reader",
    deleted: false,
    inherited: false,
    emailAddress: email,
    ...over,
  };
}

const LINK: PermissionInfo = { id: "anyoneWithLink", type: "anyone", role: "reader", deleted: false, inherited: false };

/**
 * A shared drive holding production's year folder with October and November, its inbox, its finance sheet and
 * its Tool folder with the tool spreadsheet and the log; and the test copy's, inside the year folder, with October
 * only. The admin and support are the drive's members. No Bank statements folder yet.
 */
function demoDrive() {
  const drive = new FakeDrive();
  drive.permissions.set(drive.driveId, [person(ADMIN, { role: "organizer" }), person(SUPPORT, { role: "organizer" })]);
  const year = drive.addPath(["2026 Finance"]);
  const ids = {
    year,
    october: drive.addPath(["2026 Finance", "October 2026"]),
    november: drive.addPath(["2026 Finance", "November 2026"]),
    inbox: drive.addPath(["2026 Finance", "Inbox"]),
    toolFolder: drive.addPath(["Finance tool"]),
    test: drive.addPath(["2026 Finance", "Test copy"]),
    testOctober: drive.addPath(["2026 Finance", "Test copy", "October 2026"]),
    testInbox: drive.addPath(["2026 Finance", "Test copy", "Inbox"]),
    testToolFolder: drive.addPath(["2026 Finance", "Test copy", "Finance tool (test copy)"]),
  };
  drive.placeSpreadsheet(year, "sheet-prod", "Finance 2026");
  drive.placeSpreadsheet(ids.test, "sheet-test", "Finance 2026 (test copy)");
  drive.placeSpreadsheet(ids.toolFolder, "tool-prod", "Finance tool");
  drive.placeSpreadsheet(ids.toolFolder, "log-prod", "Log 2026");
  drive.placeSpreadsheet(ids.testToolFolder, "tool-test", "Finance tool (test copy)");
  drive.placeSpreadsheet(ids.testToolFolder, "log-test", "Log 2026");
  return { drive, ids };
}

/** Records every Drive method the check calls. */
function recording(drive: SharingDrive): { drive: SharingDrive; calls: string[] } {
  const calls: string[] = [];
  const wrapped = new Proxy(drive, {
    get(target, name, receiver) {
      const value: unknown = Reflect.get(target, name, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls.push(String(name));
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { drive: wrapped, calls };
}

const check = (drive: SharingDrive, over: Partial<Parameters<typeof runSharingCheck>[1]> = {}) =>
  runSharingCheck(drive, { program, target: testCopy, year: 2026, now: NOW, allowed: [ADMIN, SUPPORT], ...over });

describe("FakeDrive.listPermissions", () => {
  it("lists the drive's members as inherited on a folder, beside the folder's own grants", async () => {
    const { drive, ids } = demoDrive();
    drive.permissions.set(ids.october, [person("guest@example.org")]);
    expect((await drive.listPermissions(ids.october)).map((p) => [p.emailAddress, p.inherited])).toEqual([
      [ADMIN, true],
      [SUPPORT, true],
      ["guest@example.org", false],
    ]);
    expect((await drive.listPermissions(drive.driveId)).map((p) => p.inherited)).toEqual([false, false]);
  });

  it("passes a folder's grant down to the files and folders in it, with the same permission ID", async () => {
    const { drive, ids } = demoDrive();
    drive.permissions.set(ids.test, [LINK]);
    const onLog = await drive.listPermissions("log-test");
    expect(onLog.find((p) => p.type === "anyone")).toEqual({ ...LINK, inherited: true });
  });

  it("lists a grant given on the item and also inherited once, as direct", async () => {
    const { drive, ids } = demoDrive();
    drive.permissions.set(ids.october, [person(SUPPORT, { role: "organizer" })]);
    const listed = await drive.listPermissions(ids.october);
    expect(listed.filter((p) => p.emailAddress === SUPPORT)).toEqual([person(SUPPORT, { role: "organizer" })]);
  });

  it("gives copies, so changing what it gives changes nothing in the fake", async () => {
    const { drive, ids } = demoDrive();
    const [first] = await drive.listPermissions(ids.october);
    first!.role = "writer";
    expect((await drive.listPermissions(ids.october))[0]!.role).toBe("organizer");
  });

  it("throws for an ID it doesn't hold, as Drive's 404 does", async () => {
    const { drive } = demoDrive();
    await expect(drive.listPermissions("no-such-file")).rejects.toThrow(/not found/);
  });
});

describe("runSharingCheck: the places it reads (AC 6, Q7 (a))", () => {
  it("reads the test copy's own places without --production, and none of production's", async () => {
    const { drive, ids } = demoDrive();
    const result = await check(drive);
    expect(result.targets.map((t) => [t.kind, t.id])).toEqual([
      ["drive", "drive"],
      ["spreadsheet", "sheet-test"],
      ["test-folder", ids.test],
      ["month", ids.testOctober],
      ["inbox", ids.testInbox],
      ["tool-folder", ids.testToolFolder],
      ["tool-spreadsheet", "tool-test"],
      ["log", "log-test"],
    ]);
    const read = result.targets.map((t) => t.id);
    for (const prod of [
      ids.year,
      ids.october,
      ids.november,
      ids.inbox,
      ids.toolFolder,
      "sheet-prod",
      "tool-prod",
      "log-prod",
    ])
      expect(read).not.toContain(prod);
  });

  it("reads production's places with --production", async () => {
    const { drive, ids } = demoDrive();
    const result = await check(drive, { target: production });
    expect(result.targets.map((t) => [t.kind, t.id])).toEqual([
      ["drive", "drive"],
      ["spreadsheet", "sheet-prod"],
      ["year", ids.year],
      ["month", ids.october],
      ["month", ids.november],
      ["inbox", ids.inbox],
      ["tool-folder", ids.toolFolder],
      ["tool-spreadsheet", "tool-prod"],
      ["log", "log-prod"],
    ]);
  });

  it("skips a month folder that doesn't exist quietly, and says which other places it couldn't find", async () => {
    const { drive } = demoDrive();
    const result = await check(drive, { year: 2027 });
    expect(result.targets.map((t) => t.kind)).toEqual(["drive", "spreadsheet", "tool-folder", "tool-spreadsheet"]);
    expect(result.notChecked).toEqual([
      "2027 Finance / Test copy wasn't found, so it wasn't checked.",
      "Inbox 2027 Finance / Test copy / Inbox wasn't found, so it wasn't checked.",
      "2027 Finance / Test copy / Bank statements wasn't found, so it wasn't checked.",
      "Log 2027 wasn't found, so it wasn't checked.",
    ]);
  });

  it("reads both folders of a month that has two, and no other place that is there twice (#683)", async () => {
    const { drive, ids } = demoDrive();
    const newer = await drive.createFolder(ids.test, "October 2026");
    const { targets } = await check(drive);
    expect(targets.filter((t) => t.kind === "month").map((t) => t.id)).toEqual([ids.testOctober, newer]);
    await drive.createFolder(ids.test, "Inbox");
    await expect(check(drive)).rejects.toThrow(SameFolderNameError);
  });

  it("reads Bank statements once it exists", async () => {
    const { drive } = demoDrive();
    const statements = drive.addPath(["2026 Finance", "Test copy", "Bank statements"]);
    const result = await check(drive);
    expect(result.targets.find((t) => t.kind === "bank-statements")?.id).toBe(statements);
    expect(result.notChecked).toEqual([]);
  });

  it("passes on the lines for places the program's settings leave out", async () => {
    const { drive } = demoDrive();
    const result = await check(drive, {
      program: { ...program, bankStatementsFolder: null, testToolSpreadsheetId: null },
    });
    expect(result.targets.map((t) => t.kind)).not.toContain("tool-folder");
    expect(result.notChecked).toEqual([
      "No Bank statements folder is set, so it wasn't checked.",
      "No tool spreadsheet is set, so the Tool folder, the tool spreadsheet and the log weren't checked.",
    ]);
  });

  it("reads the finance sheet --spreadsheet names, in place of the target's", async () => {
    const { drive, ids } = demoDrive();
    drive.placeSpreadsheet(ids.test, "sheet-other", "Another copy");
    const spreadsheet = resolveSpreadsheet(program, { spreadsheet: "sheet-other" });
    const result = await check(drive, { spreadsheet });
    expect(result.targets.filter((t) => t.kind === "spreadsheet").map((t) => [t.id, t.label])).toEqual([
      ["sheet-other", "Spreadsheet (test copy sheet-other)"],
    ]);
  });

  it("reads the --spreadsheet sheet even when the program names no test copy", async () => {
    const { drive } = demoDrive();
    const spreadsheet = resolveSpreadsheet(program, { spreadsheet: "sheet-test" });
    const result = await check(drive, { program: { ...program, testSpreadsheetId: null }, spreadsheet });
    expect(result.targets.filter((t) => t.kind === "spreadsheet").map((t) => t.id)).toEqual(["sheet-test"]);
    expect(result.notChecked.filter((l) => l.includes("finance sheet"))).toEqual([]);
  });

  it("names the finance sheet it read for the report, or none", async () => {
    const { drive, ids } = demoDrive();
    drive.placeSpreadsheet(ids.test, "sheet-other", "Another copy");
    expect((await check(drive)).sheetLabel).toBe("test copy sheet-test");
    expect((await check(drive, { target: production })).sheetLabel).toBe("PRODUCTION");
    const spreadsheet = resolveSpreadsheet(program, { spreadsheet: "sheet-other" });
    expect((await check(drive, { spreadsheet })).sheetLabel).toBe("test copy sheet-other");
    expect((await check(drive, { program: { ...program, testSpreadsheetId: null } })).sheetLabel).toBe("none checked");
  });
});

describe("runSharingCheck: what it finds", () => {
  it("flags what each place's sharing shows, and counts places and flags", async () => {
    const { drive, ids } = demoDrive();
    drive.permissions.set(ids.testOctober, [LINK]);
    drive.permissions.set(ids.testInbox, [person("guest@example.org", { role: "writer" })]);
    const result = await check(drive);
    expect(result.flags.map((f) => [f.kind, f.targetId, f.permissionId])).toEqual([
      ["link", ids.testOctober, "anyoneWithLink"],
      ["direct-extra", ids.testOctober, "anyoneWithLink"],
      ["direct-extra", ids.testInbox, "perm-guest"],
    ]);
    expect(sharingSummaryLine(result)).toBe("8 places checked, 3 flags");
  });

  it("flags anyone else who can open the Tool folder, its spreadsheet or the log, given the admin and support", async () => {
    const { drive, ids } = demoDrive();
    drive.permissions.set(ids.testToolFolder, [person("helper@example.org")]);
    const result = await check(drive);
    expect(result.toolPeopleChecked).toBe(true);
    expect(result.flags.map((f) => [f.kind, f.targetId])).toEqual([
      ["tool-extra", ids.testToolFolder],
      ["tool-extra", "tool-test"],
      ["tool-extra", "log-test"],
    ]);
    expect(result.notChecked).toEqual([
      "2026 Finance / Test copy / Bank statements wasn't found, so it wasn't checked.",
    ]);
  });

  it("checks nobody on the Tool folder without the admin's and support's addresses, and says so", async () => {
    const { drive, ids } = demoDrive();
    drive.permissions.set(ids.testToolFolder, [person("helper@example.org")]);
    const result = await check(drive, { allowed: [], program: { ...program, bankStatementsFolder: null } });
    expect(result.toolPeopleChecked).toBe(false);
    expect(result.flags).toEqual([]);
    expect(result.notChecked).toEqual([
      "No Bank statements folder is set, so it wasn't checked.",
      "The Tool folder's people weren't checked: no admin or support address is set.",
    ]);
  });

  it("only reads: every Drive method it calls is a read on the write path", async () => {
    const { drive: fake, ids } = demoDrive();
    fake.permissions.set(ids.testOctober, [LINK]);
    const { drive, calls } = recording(fake);
    await check(drive);
    expect(calls.length).toBeGreaterThan(0);
    expect([...new Set(calls)].filter((name) => DRIVE_METHODS[name as keyof typeof DRIVE_METHODS] !== "read")).toEqual(
      [],
    );
    expect(calls).toContain("listPermissions");
  });

  it("lets a Drive error through: a place it can't read stops the check", async () => {
    const { drive } = demoDrive();
    await expect(check(drive, { spreadsheet: resolveSpreadsheet(program, { spreadsheet: "gone" }) })).rejects.toThrow(
      /not found/,
    );
  });
});

describe("the report from a check", () => {
  it("lists each place read with who can open it, the flags, and what wasn't checked", async () => {
    const { drive, ids } = demoDrive();
    drive.permissions.set(ids.testInbox, [person("guest@example.org")]);
    const result = await check(drive, { year: 2026, program: { ...program, bankStatementsFolder: null } });
    const text = sharingCheckReport(result, { date: "2026-11-20", target: testCopy }).toString();
    expect(text).toContain("2026-11-20. Spreadsheet: test copy sheet-test. Folders: test folder Test copy.");
    expect(text).toContain("| direct-extra | Inbox 2026 Finance / Test copy / Inbox | guest@example.org |");
    for (const t of result.targets) expect(text).toContain(`### ${t.label} (${t.kind})`);
    expect(text).toContain("## Not checked\n\n- No Bank statements folder is set, so it wasn't checked.");
  });

  it("says none checked for the spreadsheet when it read no finance sheet", async () => {
    const { drive } = demoDrive();
    const result = await check(drive, { program: { ...program, testSpreadsheetId: null } });
    const text = sharingCheckReport(result, { date: "2026-11-20", target: testCopy }).toString();
    expect(text).toContain("2026-11-20. Spreadsheet: none checked. Folders: test folder Test copy.");
  });

  it("is unchanged for production's targets: no folders label, and as main's report when all was read", async () => {
    const { drive } = demoDrive();
    drive.addPath(["2026 Finance", "Bank statements"]);
    const result = await check(drive, { target: production });
    expect(result.notChecked).toEqual([]);
    const text = sharingCheckReport(result, { date: "2026-11-20", target: production }).toString();
    expect(text).not.toContain("Folders:");
    expect(text).not.toContain("Not checked");
    expect(text).toContain(
      "2026-11-20. Spreadsheet: PRODUCTION. Read only: nothing in Drive or the sheet was changed.",
    );
    // As main's CLI built it: the date and the sheet's label only.
    expect(text).toBe(
      buildSharingReport(result.targets, result.flags, { date: "2026-11-20", sheetLabel: "PRODUCTION" }).toString(),
    );
  });
});
