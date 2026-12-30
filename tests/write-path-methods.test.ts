// The write path's method tables (#52b §4 step 3): every method of the Drive, Gmail and Sheets ports is in its
// logged wrapper's table as a read or a write. The tables are `satisfies Record<keyof Port, ...>`, so a method
// added to a port's `Pick<>` without a decision fails the typecheck; this test pins that each wrapper holds exactly
// its table's methods, and that every write is the wrapper's own, never the inner port's passed through. That's
// what keeps a new write (48c's copyAsGoogleDoc) from going around the log.

import { describe, expect, it } from "vitest";
import { DRIVE_METHODS } from "../src/shared/write-path/drive";
import { GMAIL_METHODS } from "../src/shared/write-path/gmail";
import { SHEETS_METHODS, withLog } from "../src/shared/write-path/run";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import { DEMO_PROGRAM, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";

const FINANCE = { id: "demo-test-copy", isProduction: false, label: "the test copy" };

async function opened() {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z") });
  const { tool } = await toolSpreadsheetIn(fakes);
  await fakes.sheet(FINANCE.id).addMonth("(10) October 2026", []);
  const logged = withLog(fakes, demoContext(tool));
  return {
    drive: { logged: await logged.openDrive(), inner: await fakes.openDrive() },
    gmail: { logged: await logged.openGmail(), inner: await fakes.openGmail() },
    sheets: { logged: await logged.openSheets(FINANCE), inner: await fakes.openSheets(FINANCE) },
  };
}

const TABLES = { drive: DRIVE_METHODS, gmail: GMAIL_METHODS, sheets: SHEETS_METHODS } as const;

describe("the Drive table's property methods (#59 P0)", () => {
  it("setProperties is a logged write and findAnywhereByAppProperty a read", () => {
    expect(DRIVE_METHODS.setProperties).toBe("write");
    expect(DRIVE_METHODS.findAnywhereByAppProperty).toBe("read");
  });
});

describe("the Drive table's permission list (#72, 72b)", () => {
  it("is a read: the logged Drive passes the inner port's answer through and logs nothing", async () => {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z") });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    const folder = fakes.drive.addPath(["2026 Demo", "October"]);
    fakes.drive.permissions.set(folder, [
      {
        id: "perm-guest",
        type: "user",
        role: "reader",
        deleted: false,
        inherited: false,
        emailAddress: "guest@example.org",
      },
    ]);
    const logged = await withLog(fakes, demoContext(tool)).openDrive();

    expect(DRIVE_METHODS.listPermissions).toBe("read");
    const listed = await logged.listPermissions(folder);
    expect(listed.map((p) => p.id)).toEqual(["perm-guest"]);
    expect(listed).toEqual(await fakes.drive.listPermissions(folder));
    expect(await logRows(fakes, toolFolder)).toEqual([]);
  });
});

describe("the Sheets table's read of several tabs", () => {
  it("is a read: the logged sheet passes the inner port's answer through and logs nothing", async () => {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z") });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    const finance = fakes.sheet(FINANCE.id);
    await finance.addMonth("(10) October 2026", [[cell("05.10.2026"), cell("Demo Shop")]]);
    await finance.addTab("Cash", [[cell("06.10.2026")]]);
    const logged = await withLog(fakes, demoContext(tool)).openSheets(FINANCE);

    expect(SHEETS_METHODS.readTabs).toBe("read");
    const read = await logged.readTabs(["Cash", "(10) October 2026"]);
    expect(read.map((t) => t.title)).toEqual(["Cash", "(10) October 2026"]);
    expect(read).toEqual(await finance.readTabs(["Cash", "(10) October 2026"]));
    expect([finance.writes, finance.batches]).toEqual([[], []]);
    expect(await logRows(fakes, toolFolder)).toEqual([]);
  });
});

describe("the write path's method tables", () => {
  for (const [port, table] of Object.entries(TABLES) as [keyof typeof TABLES, Record<string, string>][]) {
    it(`the logged ${port} holds exactly its table's methods`, async () => {
      const { logged } = (await opened())[port];
      expect(Object.keys(logged).sort()).toEqual(Object.keys(table).sort());
    });

    it(`every ${port} write is the wrapper's own, not the inner port's`, async () => {
      const { logged, inner } = (await opened())[port];
      const writes = Object.entries(table)
        .filter(([, place]) => place === "write")
        .map(([name]) => name);
      expect(writes.length).toBeGreaterThan(0);
      for (const name of writes) {
        const own = (logged as unknown as Record<string, unknown>)[name];
        const theirs = (inner as unknown as Record<string, unknown>)[name];
        expect(typeof own, name).toBe("function");
        expect(own, name).not.toBe(theirs);
      }
    });
  }
});
