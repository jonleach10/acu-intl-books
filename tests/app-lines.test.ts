// GET /api/lines/:id: one bank line in words, its Category and Tag, what to choose from and what the vendor rules give it.
// Through the app's HTTP API on the fake ports. Made-up data; every IBAN is DE00.

import { describe, expect, it } from "vitest";
import { LINE_CHANGED, NO_CATEGORIES_TO_CHOOSE, NO_TOOL_FOR_CHOICES, RULES_NEED_FIXING } from "../src/app/server/lines";
import { SHEET_UNREADABLE } from "../src/app/server/routes/months";
import { cell } from "../src/sandbox/fakes/sheets";
import { bankLineKey, parseBankLineKey } from "../src/shared/items/key";
import { RULES_NOT_SET_UP } from "../src/shared/rules/load";
import { LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { type Built, FINANCE, get, plantSupportRun, TOOL } from "./helpers/app-context";
import {
  bank,
  BOOKS,
  CATEGORY,
  HEADERS,
  KIOSK,
  lineApp,
  linePath,
  OCTOBER,
  readLine,
  subject,
  TAG,
} from "./helpers/line-app";

const IBAN = "DE00123456781234567890";
const GONE = [409, { error: LINE_CHANGED, line: null }];
const answer = async (built: Built, path: string): Promise<[number, unknown]> => {
  const res = await get(built.app, path);
  return [res.status, await res.json()];
};

describe("a bank line", () => {
  it("is in words, with its Category and Tag, the choices and what the rules give it", async () => {
    const built = await lineApp();
    expect(await readLine(built, BOOKS)).toEqual({
      line: {
        tab: OCTOBER,
        date: "03.10.2026",
        vendor: "Example Books",
        amount: "€24.90",
        key: bankLineKey(BOOKS),
        category: "",
      },
      month: "October 2026",
      choices: {
        category: { holds: "", choices: ["Books", "Supplies", "Refunds", "Other income", "Travel"], says: null },
        tag: { holds: [], choices: ["Events", "Term 1"], says: null },
      },
      rules: { category: "Books", tags: ["Events"], says: "Matched by the Vendor column" },
      missing: [],
      seen: expect.stringMatching(/^[a-z]{7}-[a-z]{7}-[a-z]{7}$/),
    });
    expect(await readLine(built, KIOSK)).toMatchObject({
      line: { category: "Travel" },
      choices: { category: { holds: "Travel" }, tag: { holds: ["Events"] } },
      rules: { category: "", tags: [] },
    });
  });

  it("has the key that the month's own list gives it", async () => {
    const built = await lineApp();
    const { months } = (await (await get(built.app, "/api/months")).json()) as {
      months: { lines: { key: string }[] }[];
    };
    expect(months[0]!.lines.map((l) => l.key)).toEqual([bankLineKey(BOOKS), bankLineKey(KIOSK)]);
  });

  it("takes the rule's Credit category when its amount shows money in", async () => {
    const lines = [bank("05.10.2026", "Example Payer", "plus €5.00"), bank("06.10.2026", "Example Payer", "€5.00")];
    const built = await lineApp({ lines });
    expect((await readLine(built, subject("05.10.2026", 500))).rules).toMatchObject({ category: "Refunds" });
    expect((await readLine(built, subject("06.10.2026", 500))).rules).toMatchObject({ category: "" });
  });

  it("offers the Tag column's own dropdown too, but no tag turned off, twice there or with a comma", async () => {
    const tagOptions = ["events", "Field Trip", "Old Tag", "A, B", " ", `Ref ${IBAN}`];
    expect((await readLine(await lineApp({ tagOptions }), BOOKS)).choices!.tag!.choices).toEqual([
      "Events",
      "Term 1",
      "Field Trip",
    ]);
  });

  it("offers no tag of the dropdown's that the Tags tab has and can't be read there", async () => {
    const Tags: Record<string, string>[] = [{ Tag: "Events" }, { Tag: "Old Tag", "Turned off on": "last week" }];
    const tagOptions = ["Old Tag", "Events", "Field Trip"];
    const built = await lineApp({ tagOptions, rules: { Vendors: [], Tags } });
    expect((await readLine(built, BOOKS)).choices!.tag!.choices).toEqual(["Events", "Field Trip"]);
    // With no header row, nobody can say which tags are off.
    built.fakes.sheet(TOOL).tab("Tags").grid[0]![0] = cell("Label");
    expect((await readLine(built, BOOKS)).choices!.tag).toBeNull();
    expect((await readLine(built, KIOSK)).choices!.tag!.choices).toEqual(["Events"]);
  });

  it("offers no Category of the dropdown's as a tag, on or turned off, in any spelling", async () => {
    const categories: Record<string, string>[] = [
      { Category: "Books" },
      { Category: "Travel" },
      { Category: "Old", "Turned off on": "01.10.2026" },
    ];
    const tagOptions = ["Books", "travel ", "Old", "Field Trip"];
    const built = await lineApp({ categories, tagOptions });
    expect((await readLine(built, BOOKS)).choices!.tag!.choices).toEqual(["Events", "Term 1", "Field Trip"]);
  });

  it("offers a tag with a Category's name that is on the Tags tab, unless it is turned off there", async () => {
    const Tags: Record<string, string>[] = [{ Tag: "Travel" }, { Tag: "Books", "Turned off on": "01.10.2026" }];
    const built = await lineApp({ tagOptions: ["Books", "Supplies", "Travel"], rules: { Vendors: [], Tags } });
    expect((await readLine(built, BOOKS)).choices!.tag!.choices).toEqual(["Travel"]);
  });

  it("keeps a Category's name that the line's Tag holds already among the choices", async () => {
    const lines = [bank("05.10.2026", "Example Books", "€22.22", "", "Supplies")];
    const built = await lineApp({ lines, tagOptions: ["Books", "Supplies"] });
    expect((await readLine(built, subject("05.10.2026", 2222))).choices!.tag).toMatchObject({
      holds: ["Supplies"],
      choices: ["Events", "Term 1", "Supplies"],
    });
  });

  it("offers no Tag on a tab with no Tag column", async () => {
    const headers = HEADERS.filter((h) => h !== "Tag");
    const lines = [bank("03.10.2026", "Example Books", "€24.90").filter((_, i) => i !== TAG)];
    const detail = await readLine(await lineApp({ headers, lines }), BOOKS);
    expect([detail.choices!.tag, detail.rules!.tags]).toEqual([null, []]);
  });

  it("is told from its equal by its place, wherever the line stands now", async () => {
    const lines = [bank("15.10.2026", "Example Cafe", "€3.50"), bank("15.10.2026", "Example Bar", "€3.50")];
    const built = await lineApp({ lines });
    const vendorAt = async (place: number) => (await readLine(built, subject("15.10.2026", 350, place))).line.vendor;
    expect([await vendorAt(1), await vendorAt(2)]).toEqual(["Example Cafe", "Example Bar"]);
    built.fakes
      .sheet(FINANCE)
      .tab(OCTOBER)
      .grid.splice(1, 0, bank("01.10.2026", "Example Shop", "€1.00"));
    expect([await vendorAt(1), await vendorAt(2)]).toEqual(["Example Cafe", "Example Bar"]);
  });

  it("holds no bank identifier, and neither do its choices", async () => {
    const built = await lineApp({
      lines: [bank("03.10.2026", `Example ${IBAN}`, "€24.90", `Travel ${IBAN}`, `Events, ${IBAN}`)],
    });
    expect(JSON.stringify(await readLine(built, BOOKS))).not.toMatch(/\d{8}/);
  });
});

describe("`seen`", () => {
  const seenOf = async (change: (row: ReturnType<typeof bank>) => void) => {
    const built = await lineApp();
    change(built.fakes.sheet(FINANCE).tab(OCTOBER).grid[2]!);
    return (await readLine(built, KIOSK)).seen.split("-");
  };

  it("has a part each for the line, its Category and its Tag", async () => {
    const before = await seenOf(() => {});
    const changes = [
      await seenOf((r) => void (r[1] = cell("Example Shop"))),
      await seenOf((r) => void (r[CATEGORY] = cell("Books"))),
      await seenOf((r) => void (r[TAG] = cell(""))),
      await seenOf((r) => void (r[5] = cell("A note"))),
    ];
    expect(changes.map((seen) => seen.map((part, i) => part !== before[i]))).toEqual([
      [true, false, false],
      [false, true, false],
      [false, false, true],
      [false, false, false],
    ]);
  });
});

describe("a line that can't be found", () => {
  it.each([
    ["is gone", linePath(subject("04.10.2026", 2490))],
    ["is an equal line that isn't there", linePath(subject("03.10.2026", 2490, 2))],
    ["is on a tab that is gone", linePath({ ...BOOKS, tab: "(9) September 2026" })],
    ["is on a tab that is no month's", linePath({ ...BOOKS, tab: "Template" })],
    ["never had this key", "/api/lines/2"],
    ["has a key that a bank line's isn't", `/api/lines/${encodeURIComponent("month:2026-10")}`],
  ])("one that %s is a 409 with the sentence", async (_what, path) => {
    const built = await lineApp();
    await built.fakes.sheet(FINANCE).addTab("Template", [HEADERS.map((h) => cell(h))]);
    expect(await answer(built, path)).toEqual(GONE);
  });

  it("is a 409 too when two tabs have one that fits", async () => {
    const built = await lineApp();
    const finance = built.fakes.sheet(FINANCE);
    // One sheet can't have a title twice, but two open finance sheets might.
    finance.tabs.push({ ...structuredClone(finance.tab(OCTOBER)), sheetId: 99 });
    expect(await answer(built, linePath(BOOKS))).toEqual(GONE);
  });

  it("parses only a key that was made for a bank line", () => {
    const key = bankLineKey(BOOKS);
    expect(parseBankLineKey(key)).toEqual(BOOKS);
    for (const text of [`7/${key}`, `${key}#abcdefg`, "file:scan-1", key.replace("|1", "|0"), ""]) {
      expect(parseBankLineKey(text)).toBeNull();
    }
  });
});

describe("what can't be read", () => {
  const partOf = async (built: Built) => {
    const { choices, rules, missing } = await readLine(built, BOOKS);
    return { choices: choices !== null, rules: rules !== null, missing };
  };

  it.each<[string, Parameters<typeof lineApp>[0], object]>([
    ["the rule tabs aren't there", { rules: null }, { choices: false, rules: false, missing: [RULES_NOT_SET_UP] }],
    ["no Category is listed", { categories: [] }, { choices: false, missing: [NO_CATEGORIES_TO_CHOOSE] }],
    [
      "a Category can't be read",
      { categories: [{ Category: "Books", "Used for": "Sometimes" }] },
      { choices: false, missing: [`Categories tab: Row 2, Books: Used for "Sometimes" isn't Debit, Credit or Both.`] },
    ],
    [
      "a vendor rule is wrong, which leaves the choices",
      { rules: { Vendors: [{ "Bank text starts with": "EXAMPLE BOOKS" }] } },
      { choices: true, rules: false, missing: [RULES_NEED_FIXING] },
    ],
  ])("is said in words when %s", async (_what, opts, expected) => {
    expect(await partOf(await lineApp(opts))).toMatchObject(expected);
  });

  it("is said in words with blank rule tabs, and with a tool spreadsheet that can't be used", async () => {
    const built = await lineApp();
    const tool = built.fakes.sheet(TOOL);
    for (const tab of ["Vendors", "Credits", "Tags"]) tool.tab(tab).grid = [];
    expect(await partOf(built)).toEqual({ choices: true, rules: false, missing: [RULES_NOT_SET_UP] });
    const open = built.fakes.openSheets.bind(built.fakes);
    built.fakes.openSheets = async (target) => {
      if (target.id === TOOL) throw new Error("Sheets is down");
      return open(target);
    };
    await built.ctx.settings.read({ fresh: true });
    expect(await partOf(built)).toEqual({ choices: false, rules: false, missing: [NO_TOOL_FOR_CHOICES] });
  });

  it("is a 502 in plain words when the finance sheet can't be, and support's line has no date or amount", async () => {
    const built = await lineApp();
    built.fakes.sheet(FINANCE).onRead = () => {
      throw new Error("Sheets is down");
    };
    expect(await answer(built, linePath(BOOKS))).toEqual([
      502,
      { error: SHEET_UNREADABLE, problemId: expect.any(String) },
    ]);
    expect(built.served).toEqual([expect.stringMatching(/^GET \/api\/lines\/:id: unexpected \(problem \w+\) Error/)]);
  });
});

describe("the read", () => {
  it.each([
    ["free", false],
    ["held by a run", true],
  ])("answers and writes nothing, with the lock %s, also while Settings need fixing", async (_what, held) => {
    for (const signer of ["The admin", ""]) {
      const built = await lineApp();
      if (held) plantSupportRun(built.fakes);
      const settings = built.fakes.sheet(TOOL).tab("Settings").grid;
      settings.find((r) => r[0]!.text === "Signer")![1] = cell(signer);
      const files = built.fakes.drive.files.length;
      expect((await readLine(built, BOOKS)).choices).not.toBeNull();
      expect([built.fakes.spreadsheets.journal, built.fakes.drive.files.length]).toEqual([[], files]);
    }
  });

  it("reads one month tab, however many there are, and the import record", async () => {
    const built = await lineApp();
    const finance = built.fakes.sheet(FINANCE);
    await finance.addTab("(9) September 2026", [HEADERS.map((h) => cell(h))]);
    await readLine(built, BOOKS);
    expect(Object.fromEntries(finance.reads)).toEqual({ [OCTOBER]: 1, [LEDGER_TAB]: 1 });
  });
});
