// How often the Rules screen asks Google, which takes 60 reads a minute from one person: every call to the two
// spreadsheets that the real class would send as one read, counted on the fakes. Made-up data.

import { describe, expect, it } from "vitest";
import type { RulePreview, RuleRefused, RulesView } from "../src/app/api";
import { cell, type FakeSheets } from "../src/sandbox/fakes/sheets";
import { LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { type Built, FINANCE, get, post, PROGRAM, TOOL } from "./helpers/app-context";
import { counted } from "./helpers/counted-reads";
import { bank, CATEGORY, HEADERS, lineApp, OCTOBER } from "./helpers/line-app";
import { listSheets, placeTestCopies } from "./helpers/settings";

/** 2027's finance sheet. */
const NEXT = "demo-2027";

const VENDORS = Array.from({ length: 10 }, (_, i) => ({
  "Bank text starts with": `EXAMPLE SHOP ${i}`,
  Vendor: `Example Shop ${i}`,
  Category: "Books",
}));
/** Lines on rows 2 to 11, one for each rule, none with a Category. */
const LINES = () => VENDORS.map((v, i) => bank(`${String(i + 1).padStart(2, "0")}.10.2026`, v.Vendor, "€4.00"));

async function build(): Promise<Built> {
  const built = await lineApp({ rules: { Vendors: VENDORS }, lines: LINES() });
  // Settings are read on the first request and kept from then on, by the app's own cache.
  await get(built.app, "/api/rules");
  built.fakes.clock.advance(120_000);
  return built;
}

const list = async (built: Built) =>
  (await (await get(built.app, "/api/rules")).json()) as Extract<RulesView, { state: "ready" }>;

/** What the form asks when a rule is opened, or once the typing stops. */
async function preview(built: Built, rules: Awaited<ReturnType<typeof list>>, at: number, category = "") {
  const { id, shows } = rules.vendors[at]!;
  const fields = category === "" ? {} : { Category: category };
  const res = await post(built.app, "/api/rules/preview", { do: "edit", tab: "Vendors", rule: { id, shows }, fields });
  return { status: res.status, body: (await res.json()) as RulePreview & RuleRefused };
}

const fillOctober = (built: Built, row: number, text: string): void =>
  void (built.fakes.sheet(FINANCE).tab(OCTOBER).grid[row - 1]![CATEGORY] = cell(text));

describe("the reads of the Rules screen", () => {
  // The month tabs, then the finance sheet by itself for its import record: a list of tabs and a read each.
  it("takes the list's 3 and 4 more to open ten rules one after the other", async () => {
    const built = await build();
    const count = counted(built.fakes.sheet(TOOL), built.fakes.sheet(FINANCE));
    const rules = await list(built);
    expect(count.reads).toBe(3);
    for (let at = 0; at < 10; at++) expect((await preview(built, rules, at)).body.lines).toBe(1);
    expect(count.reads).toBe(7);
  });

  it("takes one fewer for all ten with the import record in the tool spreadsheet", async () => {
    const built = await build();
    const [finance, tool] = [built.fakes.sheet(FINANCE), built.fakes.sheet(TOOL)];
    await tool.addTab(LEDGER_TAB, finance.tab(LEDGER_TAB).grid);
    const count = counted(tool, finance);
    const rules = await list(built);
    for (let at = 0; at < 10; at++) expect((await preview(built, rules, at)).body.lines).toBe(1);
    expect(count.reads).toBe(6);
  });

  it("stays under 20 in any minute of typing, however many pauses there are", async () => {
    const built = await build();
    const rules = await list(built);
    const count = counted(built.fakes.sheet(TOOL), built.fakes.sheet(FINANCE));
    const at: number[] = [];
    // A pause every 2 seconds for 3 minutes, each with something else in the form.
    for (let n = 0; n < 90; n++) {
      await preview(built, rules, 0, n % 2 === 0 ? "Travel" : "Supplies");
      at.push(count.reads);
      built.fakes.clock.advance(2000);
    }
    const inAMinute = at.map((reads, n) => reads - (at[n - 30] ?? 0));
    expect(Math.max(...inAMinute)).toBeLessThanOrEqual(10);
    expect(count.reads).toBeGreaterThan(10);
  });

  it("reads two years' finance sheets in 2 each, however many month tabs they have", async () => {
    const built = await build();
    const [tool, finance, next] = [TOOL, FINANCE, NEXT].map((id) => built.fakes.sheet(id));
    await tool!.addTab(LEDGER_TAB, finance!.tab(LEDGER_TAB).grid);
    const names = "January February March April May June July August September October November December".split(" ");
    // 2026 up to the month the fixture has, then all of 2027 in its own sheet.
    const add = (sheet: FakeSheets, title: string) => sheet.addTab(title, [HEADERS.map((h) => cell(h))]);
    for (const [i, name] of names.slice(0, 9).entries()) await add(finance!, `(${i + 1}) ${name} 2026`);
    for (const [i, name] of names.entries()) await add(next!, `(${i + 1}) ${name} 2027`);
    placeTestCopies(built.fakes.drive, PROGRAM, NEXT);
    await listSheets(built.fakes, TOOL, [2026, FINANCE], [2027, NEXT]);
    // Reads the list of finance sheets again.
    await get(built.app, "/api/months");
    const rules = await list(built);
    const count = counted(finance!, next!);
    for (let at = 0; at < 10; at++) expect((await preview(built, rules, at)).status).toBe(200);
    expect(count.reads).toBe(4);
  });

  it("sees a line filled by hand once the minute is over, and at once after the list is read", async () => {
    const built = await build();
    const rules = await list(built);
    expect((await preview(built, rules, 0)).body.lines).toBe(1);
    fillOctober(built, 2, "Travel");
    built.fakes.clock.advance(59_000);
    expect((await preview(built, rules, 0)).body.lines).toBe(1);
    built.fakes.clock.advance(2000);
    expect((await preview(built, rules, 0, "Travel")).body.lines).toBe(0);

    fillOctober(built, 3, "Travel");
    expect((await preview(built, rules, 1, "Travel")).body.lines).toBe(1);
    await list(built);
    expect((await preview(built, rules, 1, "Travel")).body.lines).toBe(0);
  });

  it("saves by the sheets as they are, and forgets what it kept", async () => {
    const built = await build();
    const rules = await list(built);
    const before = await preview(built, rules, 0, "Travel");
    fillOctober(built, 2, "Supplies");
    const { id, shows } = rules.vendors[0]!;
    const res = await post(built.app, "/api/rules/change", {
      do: "edit",
      tab: "Vendors",
      rule: { id, shows },
      fields: { Category: "Travel" },
      digest: before.body.digest,
    });
    expect(await res.json()).toMatchObject({ saved: true, filled: 0, leftAlone: 1 });
    expect(built.fakes.sheet(FINANCE).tab(OCTOBER).grid[1]![CATEGORY]!.text).toBe("Supplies");
    // The rule it shows is the old one, so a preview from what was kept would still take it.
    expect((await preview(built, rules, 0, "Supplies")).status).toBe(409);
  });

  it("asks again after a read that failed", async () => {
    const built = await build();
    const rules = await list(built);
    const finance = built.fakes.sheet(FINANCE);
    const readTabs = finance.readTabs.bind(finance);
    finance.readTabs = () => Promise.reject(new Error("Sheets is down"));
    expect((await preview(built, rules, 0)).status).toBe(502);
    finance.readTabs = readTabs;
    expect((await preview(built, rules, 0)).status).toBe(200);
  });
});
