// A problem report's file name in the log: whole when it is exactly the app's own form, and scrubbed as any other name
// when it is anything else, however near. Names are drawn from fixed seeds. Synthetic values: every IBAN starts DE00.

import { describe, expect, it } from "vitest";
import { scrubBankIds } from "../src/shared/bank-ids";
import { buildLogRow, LOG_COLUMNS } from "../src/shared/log/format";
import { parseRunId, reportFileNames } from "../src/shared/problem-report/report";
import { groupLog, parseLog } from "../src/shared/log/read";
import { newRunId } from "../src/shared/run-lock/record";
import { changeWords } from "../src/shared/undo/words";
import { DEMO_PROGRAM } from "./helpers/log-rows";
import { forAll, type Gen } from "./helpers/property";

/** The log row for an uploaded file of this name. */
function rowFor(name: string): string[] {
  return buildLogRow({
    time: new Date("2026-11-14T14:20:05.000Z"),
    offsetMinutes: 60,
    run: "20261114-152005-a1b2c3",
    person: "The admin (admin@example.org)",
    why: "The admin sent a problem report to support",
    change: "20261114-152005-a1b2c3-1",
    kind: "file uploaded",
    where: "Drive",
    via: "app",
    version: "0.1.0",
    what: { name, id: "file-1" },
  });
}

/** Its What and Masked. */
function logged(name: string): { what: string; masked: string } {
  const row = rowFor(name);
  return { what: row[LOG_COLUMNS.indexOf("What")]!, masked: row[LOG_COLUMNS.indexOf("Masked")]! };
}

const drawn = (g: Gen, from: string, min: number, max = min): string =>
  g.array(min, max, (d) => d.pick([...from])).join("");
const DIGITS = "0123456789";

/** A name as the app makes one, from any moment of 2026 to 2035: digits alone in its last part too. */
function ownName(g: Gen): string {
  const at = new Date(Date.UTC(2026, 0, 1) + g.int(0, 9 * 365 * 86_400) * 1_000);
  const id = parseRunId(newRunId(at, g.pick([0, 60, 120]), drawn(g, g.bool() ? DIGITS : `${DIGITS}abcdef`, 6)))!;
  const { report, error } = reportFileNames(id);
  return g.pick([report, error]);
}

/** A bank identifier, or a number that could be one. */
const identifier = (g: Gen): string =>
  g.pick([
    () => `DE00${drawn(g, DIGITS, 18)}`,
    () => `DE00 ${g.array(4, 4, (d) => drawn(d, DIGITS, 4)).join(" ")} ${drawn(g, DIGITS, 2)}`,
    () => drawn(g, DIGITS, 8, 20),
    () => `${drawn(g, DIGITS, 8)}-${drawn(g, DIGITS, 6)}-${drawn(g, DIGITS, 6, 9)}`,
  ])();

/** A name that isn't the app's: near its form, with something in it that isn't. */
function otherName(g: Gen): string {
  const own = ownName(g);
  const [day, time, hex] = own.replace(/(-error)?\.txt$/, "").split("-") as [string, string, string];
  return g.pick([
    () => identifier(g),
    () => `${identifier(g)}.txt`,
    () => `${identifier(g)}-error.txt`,
    () => `${identifier(g)} ${own}`,
    () => `${own} ${identifier(g)}`,
    () => own.replace(".txt", `-${identifier(g)}.txt`),
    () => `${drawn(g, DIGITS, 1, 3)}${own}`,
    () => `${own}\n`,
    () => own.replace(".txt", g.pick([".pdf", "", ".TXT", "-sent.txt", ".txt.txt"])),
    // A day, a time or a last part that no run ID has.
    () => `${day.slice(0, 4)}${g.pick(["00", "13", "99"])}${day.slice(6)}-${time}-${hex}.txt`,
    () => `${day.slice(0, 6)}${g.pick(["00", "32", "99"])}-${time}-${hex}.txt`,
    () => `${g.int(10, 19)}${day.slice(2)}-${time}-${hex}.txt`,
    () => `${day}-${g.pick(["24", "77"])}${time.slice(2)}-${hex}.txt`,
    () => `${day}-${time}-${drawn(g, DIGITS, 7, 10)}.txt`,
    () => `${day}-${time}-${drawn(g, "ABCDEF", 1)}${hex.slice(1)}.txt`,
    () => `${day}${time}${hex}.txt`,
  ])();
}

describe("a problem report's file name in the log", () => {
  it("is whole, with its error's, and nothing says it was masked", () => {
    forAll({ seed: 582, runs: 1_000 }, ownName, (name) => {
      expect(logged(name)).toEqual({ what: `${name} (file-1)`, masked: "" });
    });
  });

  it("is the only name the bank rule lets by: any other is scrubbed as before", () => {
    let scrubbed = 0;
    forAll({ seed: 5820, runs: 4_000 }, otherName, (name) => {
      const clean = scrubBankIds(name);
      if (clean !== name) scrubbed++;
      expect(logged(name)).toEqual({ what: `${clean} (file-1)`, masked: clean === name ? "" : "yes" });
    });
    // Nearly every one drawn holds something the rule takes, so the property says something.
    expect(scrubbed).toBeGreaterThan(3_500);
  });
});

describe("a problem report's file name in Run History", () => {
  it("is whole, and what stands round it is scrubbed, also in a log that someone edited by hand", () => {
    forAll(
      { seed: 5821, runs: 1_000 },
      (g) => ({ name: ownName(g), folder: identifier(g) }),
      ({ name, folder }) => {
        const cells = rowFor("x");
        // Past buildLogRow, so nothing was scrubbed on the way in.
        cells[LOG_COLUMNS.indexOf("What")] = `${name} (file-1)`;
        cells[LOG_COLUMNS.indexOf("To")] = `Demo tool / ${folder} [folder-1]`;
        const [change] = groupLog(parseLog([cells], 2026)).runs[0]!.changes;

        expect(changeWords(change!, DEMO_PROGRAM)).toBe(`Added ${name} to ${scrubBankIds(folder)}`);
        expect(scrubBankIds(folder)).not.toBe(folder);
      },
    );
  });
});
