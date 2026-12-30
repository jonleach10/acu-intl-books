// An import's reason in the log (#453): every import's now names its file and its time. What reads a reason back or shows
// one gives the same as before, for the rows logged with the old reason and the new. Synthetic data only.

import { describe, expect, it } from "vitest";
import { maskIban, scrubBankIds } from "../src/shared/bank-ids";
import { refusedByGoogle } from "../src/shared/google-errors";
import { buildLogRow, type LogEntry } from "../src/shared/log/format";
import {
  finishedWhy,
  IMPORT_WHY,
  importWhy,
  neverLandedWhy,
  readImportWhy,
  readNeverLandedWhy,
  shownWhy,
} from "../src/shared/log/import-why";
import { groupLog, type LogGroups, parseLog } from "../src/shared/log/read";
import { monthTabTitle } from "../src/shared/tabs";
import { historyChanges } from "../src/shared/undo/history";
import { keptWords } from "../src/shared/undo/words";
import { DEMO_PERSON, DEMO_PROGRAM } from "./helpers/log-rows";

const AT = new Date("2026-10-25T16:00:00.000Z");
const NEW_WHY = importWhy(maskIban("DE00123456780000000000_EUR_31-10-2026_0930.csv"), AT);
const RUN = "20261025-170000-a1b2c3";

/** An imported row's cell, as the write path logs it. */
const added = (why: string): LogEntry => ({
  time: AT,
  offsetMinutes: 60,
  run: RUN,
  person: DEMO_PERSON,
  why,
  change: `${RUN}-1`,
  kind: "row added",
  where: "Finance sheet",
  via: "CLI import-bank-statement",
  version: "0.1.0",
  tab: "(10) October 2026",
  row: 7,
  column: "Vendor",
  newValue: "Example Shop",
  newExact: { kind: "text", text: "Example Shop" },
});
const logOf = (...entries: LogEntry[]): LogGroups => groupLog(parseLog(entries.map(buildLogRow), 2026));

describe("the reason, whatever the file is called", () => {
  it.each([
    "DE00123456780000000000_EUR_31-10-2026_0930.csv",
    "umsaetze_20261025.csv",
    "Kontonummer",
    "Mandatsreferenz",
    "export, Imported at noon.csv",
  ])("%s: the log keeps it as it is built, and gives back its time", (name) => {
    const why = importWhy(maskIban(name), AT);
    const row = parseLog([buildLogRow(added(why))], 2026)[0]!;
    expect([row.why, row.masked]).toEqual([why, false]);
    expect(scrubBankIds(why)).toBe(why);
    const read = readImportWhy(row.why);
    expect(read).toMatchObject({ kind: "named", importedAt: AT.toISOString() });

    // The finish of a stopped import names the file and the time the same way, and each month tab.
    const { source, importedAt } = read as { source: string; importedAt: string };
    const kept = (reason: string) => parseLog([buildLogRow(added(reason))], 2026)[0]!.why;
    const finished = kept(finishedWhy(source, importedAt));
    expect([finished, shownWhy(finished)]).toEqual([finishedWhy(source, importedAt), "Finished a stopped import"]);
    for (let month = 1; month <= 12; month++) {
      const tab = monthTabTitle(2026, month);
      const letGo = kept(neverLandedWhy(tab, source, importedAt));
      expect(readNeverLandedWhy(letGo)).toEqual({ tab, importedAt });
      expect([readImportWhy(letGo), shownWhy(letGo)]).toEqual([null, `A stopped import's rows never reached ${tab}`]);
    }
  });

  it("lets go of nothing once its time was changed, or for any other reason", () => {
    const why = neverLandedWhy(monthTabTitle(2026, 10), "a.csv", AT.toISOString());
    for (const other of [why.replace(/Z$/, ""), NEW_WHY, finishedWhy("a.csv", AT.toISOString()), ""])
      expect(readNeverLandedWhy(other), other).toBeNull();
  });
});

describe("what shows a reason", () => {
  it.each([IMPORT_WHY, NEW_WHY])("the runs' history gives an import's as it was: %s", (why) => {
    const run = historyChanges(logOf(added(why)), RUN, { program: DEMO_PROGRAM, going: null })!;
    expect(run.lines).toMatchObject([
      { what: "Imported bank lines into October 2026", why: "Imported from the bank export" },
    ]);
  });

  it.each([IMPORT_WHY, NEW_WHY])("undo's words for a change an import came after stay as they were: %s", (why) => {
    const row = logOf(added(why)).rows[0]!;
    const words = keptWords({ kind: "changed by a later change", row, by: "run" }, DEMO_PROGRAM);
    expect(words).toBe("Changed by a later run on 25.10.2026 at 17:00: Imported from the bank export");
    expect(words).toMatch(/^[\x20-\x7e]*$/);
  });

  it("leaves any other reason as it is", () => {
    expect(shownWhy("No receipt needed: bank fee")).toBe("No receipt needed: bank fee");
  });
});

describe("refusedByGoogle: whether a failed write is known not to have been applied", () => {
  const error = (over: object) => Object.assign(new Error("words"), over);

  it.each([
    [{ status: 400 }, true],
    [{ status: 403 }, true],
    [{ code: "404" }, true],
    [{ status: 429 }, true],
    [{ cause: error({ status: 429 }) }, true],
    [{ status: 408 }, false],
    [{ status: 500 }, false],
    [{ status: 503 }, false],
    [{ code: "ECONNRESET" }, false],
    [{ code: "ETIMEDOUT" }, false],
    [{}, false],
  ])("%j: %s", (over, refused) => {
    expect(refusedByGoogle(error(over))).toBe(refused);
  });

  it("isn't known for what isn't an error", () => {
    expect([refusedByGoogle(null), refusedByGoogle("down")]).toEqual([false, false]);
  });
});
