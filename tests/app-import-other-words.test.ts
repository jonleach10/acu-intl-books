// A bank file with payments that were imported before, whose text the bank has changed since: a few are noted, many refuse
// the file, and the file the refusal asks for goes in without doubling one. Through the app's HTTP API on the fakes, from
// the preview to the sheet. Synthetic data only.

import { describe, expect, it } from "vitest";
import type { ImportPreview, ImportRefused } from "../src/app/api";
import type { CsvBooking } from "../src/sandbox/demo-data/bank-csv";
import { type FakeSheets, sheetRow } from "../src/sandbox/fakes/sheets";
import { LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { events } from "./helpers/app-context";
import { booking, csv, form, OCTOBER, SEPTEMBER, withCookie, type World, world } from "./helpers/bank-import";
import { DECEMBER, FINISHED, JANUARY, twoYears } from "./helpers/two-years";

const send = (w: World, path: string, file: string, digest?: string) => {
  const body = form(file);
  if (digest !== undefined) body.set("digest", digest);
  return w.app.request(path, { method: "POST", headers: withCookie, body });
};
const preview = async (w: World, ...bookings: CsvBooking[]) =>
  (await (await send(w, "/api/import/preview", csv(...bookings))).json()) as ImportPreview;

async function ready(w: World, ...bookings: CsvBooking[]) {
  const view = await preview(w, ...bookings);
  if (view.state !== "ready") throw new Error(view.message);
  return view;
}

async function imported(w: World, ...bookings: CsvBooking[]): Promise<void> {
  const { digest } = await ready(w, ...bookings);
  const { runId } = (await (await send(w, "/api/import", csv(...bookings), digest)).json()) as { runId: string };
  expect((await events(w.app, runId)).at(-1)).toMatchObject({ outcome: "finished" });
}

/** The same payment as the bank words it now. */
const reworded = (b: CsvBooking): CsvBooking => ({ ...b, bookingText: `Payment to ${b.bookingText}` });
/** So many payments of one day, each of its own amount. */
const some = (day: string, n: number) =>
  Array.from({ length: n }, (_, i) => booking(day, "EXAMPLE SHOP", -111 * (i + 1)));
const amounts = (sheets: FakeSheets, tab: string) =>
  sheets.titles().includes(tab)
    ? sheets
        .tab(tab)
        .grid.slice(1)
        .map((r) => r[2]!.text)
    : [];

const DUPLICATE =
  "may be a duplicate. An earlier import added a payment with this date and amount, but the bank's text for it was different.";
const MAY_BE_IN = (rows: number) =>
  `${rows} rows in this file may be in the finance sheet already: An earlier import added payments with the same dates and amounts, but the bank's text for them was different. Nothing was imported.`;

const NEXT = booking("08.10.2026", "EXAMPLE CAFE", -888);

describe("one to four payments in other words", () => {
  const [a, b, c, d] = some("05.10.2026", 4) as [CsvBooking, CsvBooking, CsvBooking, CsvBooking];

  it("are named in the notes, with a file that has the other rows without them", async () => {
    const w = await world();
    await imported(w, a, b, c, d);
    const view = await ready(w, NEXT, reworded(a), b, c, d);
    expect(view.counts).toMatchObject({ new: 2, alreadyIn: 3 });
    expect(view.notes).toEqual([
      `05.10.2026, Example Shop, €1.11 ${DUPLICATE}`,
      "To import the other rows without that one, download the file again with 06.10.2026 as its first day.",
    ]);
    const all = await ready(w, NEXT, ...[a, b, c, d].map(reworded));
    expect(all.notes).toHaveLength(5);
    expect(all.notes.at(-1)).toMatch(/^To import the other rows without those 4, /);
  });

  it("offer no other file when it would lose a new row, or have none", async () => {
    const w = await world();
    await imported(w, a);
    const late = booking("05.10.2026", "EXAMPLE CAFE", -888);
    for (const file of [[reworded(a), late, NEXT], [reworded(a), late], [reworded(a)]])
      expect((await ready(w, ...file)).notes).toEqual([`05.10.2026, Example Shop, €1.11 ${DUPLICATE}`]);
  });

  it("aren't noted for the same text, a second payment like it, or a payment in beside one out", async () => {
    const w = await world();
    await imported(w, a, b);
    const back = booking("05.10.2026", "EXAMPLE SHOP", 111);
    const second = booking("05.10.2026", "EXAMPLE CAFE", -111);
    // Beside one that is.
    for (const file of [[a, NEXT], [a, a], [a, second], [back]]) {
      const { notes } = await ready(w, ...file, reworded(b));
      expect(notes.filter((n) => n.includes("duplicate"))).toEqual([`05.10.2026, Example Shop, €2.22 ${DUPLICATE}`]);
    }
  });

  it("leave a line somebody typed its own note", async () => {
    const w = await world();
    await imported(w, a);
    w.finance.tab(SEPTEMBER).grid.push(sheetRow({ date: "02.09.2026", amount: "€9.99", vendor: "Typed" }));
    const { notes } = await ready(w, reworded(a), booking("02.09.2026", "EXAMPLE SHOP", -999));
    expect(notes).toEqual([
      "02.09.2026, Example Shop, €9.99 may be a duplicate. The month already has a line with this date and amount that no import added.",
      `05.10.2026, Example Shop, €1.11 ${DUPLICATE}`,
    ]);
  });

  it("that came up after the preview bring it back with the note, and nothing is imported", async () => {
    const w = await world();
    await imported(w, booking("02.10.2026", "EXAMPLE CAFE", -888));
    const file = [NEXT, reworded(a)];
    const { digest, notes } = await ready(w, ...file);
    expect(notes).toEqual([]);
    // Another Mac's import.
    await imported(w, a);
    const before = amounts(w.finance, OCTOBER);
    const res = await send(w, "/api/import", csv(...file), digest);
    expect(res.status).toBe(409);
    const { preview: now } = (await res.json()) as ImportRefused;
    expect(now).toMatchObject({ notes: [expect.stringContaining(DUPLICATE), expect.stringContaining("06.10.2026")] });
    expect(amounts(w.finance, OCTOBER)).toEqual(before);
  });
});

describe("five or more payments in other words", () => {
  const SEPT = some("30.09.2026", 2);
  const OCT = some("05.10.2026", 5);
  const OLD = [...SEPT, ...OCT];

  it("refuse the file, also at the click, and nothing is written; the file it asks for goes in and doubles none", async () => {
    const w = await world();
    const four = [...SEPT, ...OCT.slice(0, 2)];
    await imported(w, ...four);
    const file = [NEXT, ...OLD.map(reworded)];
    const { digest } = await ready(w, ...file);
    await imported(w, ...OLD);
    const before = structuredClone(w.finance.tabs.map((t) => t.grid));

    const says = {
      state: "refused",
      kind: "in-other-words",
      message: `${MAY_BE_IN(7)} To import the other new rows, download the file again with 06.10.2026 as its first day.`,
    };
    expect(await preview(w, ...file)).toEqual(says);
    const clicked = await send(w, "/api/import", csv(...file), digest);
    expect([clicked.status, await clicked.json()]).toEqual([409, { error: says.message, preview: says }]);
    expect(w.finance.tabs.map((t) => t.grid)).toEqual(before);

    expect((await ready(w, NEXT)).notes).toEqual([]);
    await imported(w, NEXT);
    expect(amounts(w.finance, OCTOBER)).toEqual(["€1.11", "€2.22", "€3.33", "€4.44", "€5.55", "€8.88"]);
    expect(amounts(w.finance, SEPTEMBER)).toEqual([expect.any(String), "€1.11", "€2.22"]);
  });

  it("name no day when the file has nothing else new, so that a payment booked late isn't lost from the next one", async () => {
    const w = await world();
    const sept = some("30.09.2026", 5);
    const oct = some("05.10.2026", 1);
    await imported(w, ...sept, ...oct);
    // An old file: it ends before the import record does.
    const says = `${MAY_BE_IN(5)} No other row in this file is new.`;
    expect(await preview(w, ...sept.map(reworded))).toMatchObject({ message: says });

    // The next one has a payment booked on the record's last day after that import, and the day it gets has it.
    const late = booking("05.10.2026", "EXAMPLE CAFE", -888);
    expect(await preview(w, NEXT, late, ...oct, ...sept.map(reworded))).toMatchObject({
      message: `${MAY_BE_IN(5)} To import the other new rows, download the file again with 01.10.2026 as its first day.`,
    });
    await imported(w, NEXT, late, ...oct);
    expect(amounts(w.finance, OCTOBER)).toEqual(["€1.11", "€8.88", "€8.88"]);
  });

  it("send the admin to support, with no day, when the only other new rows can't come without too many of these", async () => {
    const w = await world();
    await imported(w, ...OLD);
    const late = booking("05.10.2026", "EXAMPLE CAFE", -888);
    expect(await preview(w, late, ...OLD.map(reworded))).toMatchObject({
      message: `${MAY_BE_IN(7)} 1 other row is new. Call support to import it: 05.10.2026, EXAMPLE CAFE, €8.88.`,
    });
  });

  it("give an earlier day for a payment the bank booked late, and say how many come again with it", async () => {
    const w = await world();
    const few = [...some("30.09.2026", 5), ...some("05.10.2026", 1)];
    await imported(w, ...few);
    const late = booking("05.10.2026", "EXAMPLE CAFE", -888);
    const file = [late, ...few.map(reworded)];
    expect(await preview(w, ...file)).toMatchObject({
      message: `${MAY_BE_IN(6)} To import the other new rows, download the file again with 05.10.2026 as its first day. It still has 1 of these rows, and its preview names it.`,
    });
    const again = await ready(w, late, ...some("05.10.2026", 1).map(reworded));
    expect(again.notes).toEqual([`05.10.2026, Example Shop, €1.11 ${DUPLICATE}`]);
  });

  it("name the payments booked late that no file could bring in, for support, with no bank number", async () => {
    const w = await world();
    await imported(w, ...OLD);
    const late = (who: string, cents: number) => booking("05.10.2026", who, cents);
    const said = async (...file: CsvBooking[]) => {
      const view = await preview(w, NEXT, ...file, ...OLD.map(reworded));
      return view.state === "refused" ? view.message.split("first day. ")[1] : view;
    };
    expect(await said(late("EXAMPLE DE00123456780000000000", 888))).toBe(
      "1 row from before that day is new too, and that file won't have it. Call support about it: 05.10.2026, EXAMPLE …, +€8.88.",
    );
    const seven = Array.from({ length: 7 }, (_, i) => late(`EXAMPLE CAFE ${i}`, -1110 * (i + 1)));
    const many = await said(...seven);
    expect(many).toMatch(/^7 rows from before that day are new too, and that file won't have them\. Call support /);
    expect([(many as string).match(/EXAMPLE CAFE/g)!.length, many]).toEqual([
      5,
      expect.stringMatching(/; and 2 more\.$/),
    ]);
  });
});

describe("over the year end", () => {
  it("a few from a finished year name the day of a file without them, and another new one there goes to support", async () => {
    const [a, b] = some("30.12.2026", 2) as [CsvBooking, CsvBooking];
    const open = await twoYears();
    await imported(open, a, b);
    // The same import record once 2026 is finished.
    const w = await twoYears({ list: FINISHED });
    w.tool.tab(LEDGER_TAB).grid = open.tool.tab(LEDGER_TAB).grid;
    const next = booking("04.01.2027", "EXAMPLE CAFE", -888);
    const says = (rows: string, payments: string, them: string, then: string) => ({
      state: "refused",
      kind: "year-not-in-sheet",
      message: `2026 is finished, but this file has ${rows} from 2026 that may be in its finance sheet already: An earlier import added ${payments}, but the bank's text for ${them} was different. Nothing was imported. ${then}`,
    });
    const these = ["2 rows", "payments with these dates and amounts", "them"] as const;
    expect(await preview(w, next, reworded(b), reworded(a))).toEqual(
      says(...these, "To import the other new rows, download the file again with 31.12.2026 as its first day."),
    );
    expect(await preview(w, b, reworded(a))).toEqual(
      says("1 row", "a payment with this date and amount", "it", "No other row in this file is new."),
    );
    for (const day of ["29.12.2026", "31.12.2026"]) {
      const other = booking(day, "EXAMPLE CAFE", -777);
      const file = day < "30" ? [next, reworded(a), b, other] : [next, other, reworded(a), b];
      expect(await preview(w, ...file)).toMatchObject({
        message: "2026 is finished, but this file has 2 rows from 2026 that aren't in its finance sheet. Call support.",
      });
    }
    await imported(w, next);
    expect(amounts(w.next, JANUARY)).toEqual(["€8.88"]);
  });

  it("they are counted over both years, and a few go in with each year's own note", async () => {
    const w = await twoYears();
    const [dec, jan] = [some("30.12.2026", 3), some("02.01.2027", 2)];
    const next = booking("04.01.2027", "EXAMPLE CAFE", -888);
    await imported(w, ...dec, ...jan);
    expect(await preview(w, next, ...[...dec, ...jan].map(reworded))).toMatchObject({
      kind: "in-other-words",
      message: `${MAY_BE_IN(5)} To import the other new rows, download the file again with 03.01.2027 as its first day.`,
    });

    // The second year still goes in once the first year's rows are in the record.
    const few = [next, reworded(jan[0]!), jan[1]!, reworded(dec[0]!), dec[1]!, dec[2]!];
    expect((await ready(w, ...few)).notes).toEqual([
      `30.12.2026, Example Shop, €1.11 ${DUPLICATE}`,
      `02.01.2027, Example Shop, €1.11 ${DUPLICATE}`,
      "To import the other rows without those 2, download the file again with 03.01.2027 as its first day.",
    ]);
    await imported(w, ...few);
    expect([amounts(w.finance, DECEMBER).length, amounts(w.next, JANUARY).length]).toEqual([4, 4]);
    expect(w.tool.tab(LEDGER_TAB).grid.slice(4)).toHaveLength(8);
  });
});
