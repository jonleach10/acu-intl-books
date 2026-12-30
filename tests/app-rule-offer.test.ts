// The rule offer after a bank line's Category or Tag is saved: asking for it, and the same offer asked again with
// other fields, all through the routes. Made-up data; every IBAN is DE00.

import { describe, expect, it, vi } from "vitest";
import type { LineSaved, OfferAsk, OfferedLines, OfferedRule, RuleOfferAnswer, StuckView } from "../src/app/api";
import { NO_OFFER_READ, NOT_AN_ASK } from "../src/app/server/routes/lines";
import {
  CHOOSE_SIDE,
  OFFER_ENDED,
  OFFER_KEPT_MS,
  OFFERS_KEPT,
  RULES_WRONG_NO_OFFER,
} from "../src/app/server/rule-offer";
import type { CsvBooking } from "../src/sandbox/demo-data/bank-csv";
import { cell } from "../src/sandbox/fakes/sheets";
import type { RowSubject } from "../src/shared/items/key";
import {
  type Built,
  buildApp,
  demoFakes,
  FINANCE,
  get,
  plantSupportRun,
  post,
  PROGRAM,
  TOOL,
} from "./helpers/app-context";
import { booking, csv } from "./helpers/bank-import";
import { counted } from "./helpers/counted-reads";
import {
  askOffer,
  bank,
  CATEGORY,
  HEADERS,
  type LineApp,
  lineApp,
  linePath,
  OCTOBER,
  readLine,
  recordLines,
  subject,
  TAG,
} from "./helpers/line-app";
import { problemsOf, reportOn } from "./helpers/problem-report";
import type { Rows } from "./helpers/rule-tabs";
import { listSheets, placeTestCopies } from "./helpers/settings";

/** 2027's finance sheet. */
const NEXT = "demo-2027";
const IBAN = "DE00123456781234567890";
const VENDOR_COLUMN = "Matched by the Vendor column";
const REFERENCE = "This text holds a bank reference. Use the name part only.";

const BOOKS = { "Bank text starts with": "EXAMPLE BOOKS", Vendor: "Example Books", Category: "Books" };
const RULES: Rows = { Vendors: [BOOKS], Tags: [{ Tag: "Events", "Vendor rule": "EXAMPLE BOOKS" }, { Tag: "Term 1" }] };

/** The line each test sets: on row 2, with no Category. */
const CAFE = subject("03.10.2026", 400);
const LINES = () => [
  bank("03.10.2026", "Example Cafe", "€4.00"),
  bank("05.10.2026", "Example Cafe", "€15.00", "Travel"),
  bank("06.10.2026", "Example Cafe", "€16.00"),
  bank("07.10.2026", "Example Cafe Musterstadt", "€7.00"),
  bank("08.10.2026", "Example Books", "€8.00", "Travel"),
];
const build = (opts: LineApp = {}): Promise<Built> => lineApp({ rules: RULES, lines: LINES(), ...opts });

type Set = { category?: string; tags?: string[] };
async function save(built: Built, set: Set, on: RowSubject = CAFE): Promise<LineSaved> {
  const { seen } = await readLine(built, on);
  const res = await post(built.app, `${linePath(on)}/category`, { ...set, seen });
  expect(res.status).toBe(200);
  return (await res.json()) as LineSaved;
}
/** What is asked for once a save is in. */
async function offerFor(built: Built, set: Set, on: RowSubject = CAFE): Promise<RuleOfferAnswer> {
  const res = await askOffer(built, on, set);
  expect(res.status).toBe(200);
  return (await res.json()) as RuleOfferAnswer;
}
async function offerAfter(built: Built, set: Set, on?: RowSubject): Promise<RuleOfferAnswer> {
  await save(built, set, on);
  return offerFor(built, set, on);
}
const ask = async (built: Built, id: string, asked: unknown) => {
  const res = await post(built.app, `/api/offers/${id}/preview`, asked);
  return { status: res.status, body: (await res.json()) as RuleOfferAnswer & { error?: string } };
};
const asked = async (built: Built, { offer }: RuleOfferAnswer, fields: OfferAsk): Promise<OfferedRule> => {
  const { status, body } = await ask(built, offer!.id, fields);
  expect(status).toBe(200);
  return body.offer!.rules[0]!;
};

/** Each group's lines, by their dates. */
const dates = (lines: OfferedLines | null) =>
  lines && [lines.filledNow, lines.proposed, lines.alreadyMatch].map((g) => g.map((l) => l.date!.slice(0, 2)).join());
const sheets = ({ fakes }: Built) => [fakes.sheet(FINANCE), fakes.sheet(TOOL)];
/** How often either spreadsheet was written to. */
const writes = (built: Built) => sheets(built).map((s) => [s.writes.length, s.batches.length]);

describe("the rule offer after a save", () => {
  it("answers with a rule to add, its three groups and its count", async () => {
    const built = await build();
    const { offer, why, says } = await offerAfter(built, { category: "Supplies" });
    expect({ why, says }).toEqual({ why: { category: null, tag: "not set" }, says: [] });
    expect(offer).toMatchObject({ side: null, id: expect.any(String) });
    const [rule] = offer!.rules;
    expect(offer!.rules).toHaveLength(1);
    expect(rule).toMatchObject({
      kind: "add",
      bankText: "Example Cafe",
      vendor: "Example Cafe",
      category: "Supplies",
      creditCategory: "",
      tags: [],
      sets: ["category"],
      refusals: [],
    });
    expect(rule!.lines.tag).toBeNull();
    expect(rule!.lines.category!.head).toBe("Matches 4 bank lines: 2 filled now, 1 proposed for you to check.");
    expect(dates(rule!.lines.category)).toEqual(["06,07", "05", "03"]);
    expect(rule!.lines.category!.proposed).toEqual([
      {
        vendor: "Example Cafe",
        date: "05.10.2026",
        amount: "€15.00",
        month: "October 2026",
        holds: "Travel",
        gives: "Supplies",
        note: VENDOR_COLUMN,
      },
    ]);
  });

  it("answers with a change to the rule that says otherwise, naming what it gives now", async () => {
    const built = await build();
    const { offer } = await offerAfter(built, { category: "Supplies" }, subject("08.10.2026", 800));
    expect(offer!.rules).toMatchObject([
      {
        kind: "change",
        bankText: "EXAMPLE BOOKS",
        category: "Supplies",
        tags: [{ tag: "Events", months: "" }],
        sets: ["category"],
        says: ["The vendor rule for EXAMPLE BOOKS gives Books."],
      },
    ]);
    // Its tag isn't being set, so the lines it would give one aren't shown.
    expect(offer!.rules[0]!.lines.tag).toBeNull();
  });

  it("shows the Tag's lines alone when only the Tag was set, and both when both were", async () => {
    const built = await build();
    const tag = await offerAfter(built, { tags: ["Term 1"] });
    expect(tag.why).toEqual({ category: "not set", tag: null });
    expect(tag.offer!.rules[0]).toMatchObject({ sets: ["tags"], lines: { category: null } });
    expect(dates(tag.offer!.rules[0]!.lines.tag)).toEqual(["05,06,07", "", "03"]);
    const both = await offerAfter(await build(), { category: "Supplies", tags: ["Term 1"] });
    expect(both.offer!.rules).toHaveLength(1);
    expect(both.offer!.rules[0]).toMatchObject({ sets: ["category", "tags"] });
    expect([both.offer!.rules[0]!.lines.category, both.offer!.rules[0]!.lines.tag].map(dates)).toEqual([
      ["06,07", "05", "03"],
      ["05,06,07", "", "03"],
    ]);
  });

  it("shows only the payments out for a rule's Category, though the rule gives payments in one too", async () => {
    const paidIn = bank("09.10.2026", "Example Books", "", "Other income");
    paidIn[HEADERS.indexOf("Amount")] = cell("+€9.00", 9);
    const built = await build({
      rules: { Vendors: [{ ...BOOKS, "Credit category": "Refunds" }] },
      lines: [...LINES(), paidIn],
    });
    const { offer } = await offerAfter(built, { category: "Supplies" }, subject("08.10.2026", 800));
    expect(dates(offer!.rules[0]!.lines.category)).toEqual(["", "", "08"]);
  });

  it.each<[string, Set, RowSubject | undefined, LineApp, Pick<RuleOfferAnswer, "why" | "says">]>([
    [
      "cleared",
      { category: "" },
      subject("05.10.2026", 1500),
      {},
      { why: { category: "cleared", tag: "not set" }, says: [] },
    ],
    [
      "what the rules give",
      { category: "Books" },
      subject("08.10.2026", 800),
      {},
      { why: { category: "the rules give it", tag: "not set" }, says: [] },
    ],
    [
      "a vendor with Don't offer again",
      { category: "Supplies" },
      undefined,
      { rules: { Vendors: [BOOKS, { "Bank text starts with": "EXAMPLE CAFE", "Don't offer again": "Yes" }] } },
      { why: { category: "don't offer again", tag: "not set" }, says: [] },
    ],
    [
      "a turned-off rule",
      { category: "Supplies" },
      undefined,
      {
        rules: {
          Vendors: [
            BOOKS,
            { "Bank text starts with": "EXAMPLE CAFE", Vendor: "Example Cafe", "Turned off on": "01.10.2026" },
          ],
        },
      },
      {
        why: { category: "turned off", tag: "not set" },
        says: ["A turned-off vendor rule covers this bank text. Turn it on in Rules."],
      },
    ],
  ])("answers why there is none: %s", async (_what, set, on, opts, none) => {
    expect(await offerAfter(await build(opts), set, on)).toEqual({ offer: null, ...none });
  });

  it("goes by what the line holds now, also when the save changed nothing or its second write failed", async () => {
    const built = await build();
    await save(built, { category: "Supplies" });
    expect((await offerAfter(built, { category: "Supplies" })).offer!.rules).toHaveLength(1);
    const half = await build();
    half.fakes.sheet(TOOL).throwOnBatch = new Error("Sheets is down");
    expect((await save(half, { category: "Supplies" })).missed).toBeDefined();
    expect((await offerFor(half, { category: "Supplies" })).offer!.rules).toHaveLength(1);
  });

  it("is a request of its own: a save's answer never has it, whatever the save says", async () => {
    const built = await build();
    const { seen } = await readLine(built, CAFE);
    const res = await post(built.app, `${linePath(CAFE)}/category`, { category: "Supplies", seen, offer: true });
    expect(Object.keys((await res.json()) as object).sort()).toEqual(["change", "saved"]);
  });

  it.each([[null], [{}], [{ set: [] }], [{ set: "category" }], [{ set: ["category", "Vendor"] }]])(
    "is 400 for %j",
    async (body) => {
      const res = await post((await build()).app, `${linePath(CAFE)}/offer`, body);
      expect([res.status, await res.json()]).toEqual([400, { error: NOT_AN_ASK }]);
    },
  );
});

describe("while an offer is worked out", () => {
  /** Holds the first `n` reads of every month at once until each is let go. An offer makes one, and so does a line's look after a save. */
  function held({ fakes }: Built, n: number): (() => void)[] {
    const finance = fakes.sheet(FINANCE);
    const readTabs = finance.readTabs.bind(finance);
    const waiting: (() => void)[] = [];
    finance.readTabs = async (titles) => {
      if (waiting.length < n) await new Promise<void>((resolve) => waiting.push(resolve));
      return readTabs(titles);
    };
    return waiting;
  }
  const OTHER = subject("05.10.2026", 1500);

  it("the save is answered before its first read, and another line is saved before it is there", async () => {
    const built = await build();
    const waiting = held(built, 1);
    const { seen } = await readLine(built, OTHER);
    await save(built, { category: "Supplies" });
    expect(waiting).toHaveLength(0);
    let isThere = false;
    const offer = offerFor(built, { category: "Supplies" }).then((answer) => {
      isThere = true;
      return answer;
    });
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    const other = await post(built.app, `${linePath(OTHER)}/category`, { category: "Books", seen });
    expect(other.status).toBe(200);
    expect([waiting.length, isThere]).toEqual([1, false]);
    waiting[0]!();
    expect((await offer).offer!.rules).toHaveLength(1);
  });

  it("the one of two for a line that was asked for last counts, whichever is there first", async () => {
    const built = await build();
    await save(built, { category: "Supplies" });
    const waiting = held(built, 2);
    const first = offerFor(built, { category: "Supplies" });
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    // Later than the look after the save, so its reads are its own.
    built.fakes.clock.advance(3_000);
    const second = offerFor(built, { category: "Supplies" });
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    waiting[1]!();
    const newest = await second;
    waiting[0]!();
    const late = await first;
    expect((await ask(built, newest.offer!.id, {})).status).toBe(200);
    expect((await ask(built, late.offer!.id, {})).status).toBe(410);
  });
});

describe("with the bank's export kept", () => {
  /** Keeps an export of these bookings where the import does, and counts how often one is read. */
  function keep({ fakes: { drive } }: Built, ...bookings: CsvBooking[]): { reads: number } {
    const folder = drive.addPath(["2026 Demo Finances", "Demo test", "Bank statements"]);
    drive.putFile(folder, "october.csv", new TextEncoder().encode(csv(...bookings)), "text/csv");
    const count = { reads: 0 };
    const readBytes = drive.readBytes.bind(drive);
    drive.readBytes = (...of) => {
      count.reads++;
      return readBytes(...of);
    };
    return count;
  }
  const OURS = booking("03.10.2026", "CAFE NORD MUSTERSTADT 12", -400);
  /** Another Vendor by hand, and the same cafe by the bank. */
  const TYPED = () => [
    bank("03.10.2026", "Example Cafe", "€4.00"),
    bank("05.10.2026", "Coffee", "€15.00"),
    bank("06.10.2026", "Example Cafe", "€16.00"),
  ];
  const notes = ({ category }: OfferedRule["lines"]) =>
    [...category!.filledNow, ...category!.alreadyMatch].map((l) => [l.date!.slice(0, 2), l.note]);

  it("goes by the bank's text where it has the booking, and by the Vendor where it hasn't", async () => {
    const built = await build({ lines: TYPED() });
    keep(built, OURS, booking("05.10.2026", "CAFE NORD BEISPIELDORF", -1500));
    const opened = await offerAfter(built, { category: "Supplies" });
    const [rule] = opened.offer!.rules;
    expect(rule).toMatchObject({ kind: "add", bankText: "CAFE NORD MUSTERSTADT 12", vendor: "Example Cafe" });
    expect(notes(rule!.lines)).toEqual([
      ["06", VENDOR_COLUMN],
      ["03", null],
    ]);
    const shorter = await asked(built, opened, { bankText: "CAFE NORD" });
    expect(notes(shorter.lines)).toEqual([
      ["05", null],
      ["06", VENDOR_COLUMN],
      ["03", null],
    ]);
  });

  it("knows a payment in by the booking's sign, though the import record has no such line", async () => {
    const built = await build({ lines: TYPED(), recorded: false });
    keep(built, { ...booking("03.10.2026", "CAFE NORD", 400) });
    const { offer, says } = await offerAfter(built, { category: "Travel" });
    expect([offer!.side, says, offer!.rules[0]!.sets]).toEqual([null, [], ["creditCategory"]]);
  });

  it("gives no line a booking that two could be, or that two lines could have", async () => {
    const two = await build({ lines: TYPED() });
    keep(two, OURS, booking("03.10.2026", "KIOSK", -400));
    expect((await offerAfter(two, { category: "Supplies" })).offer!.rules[0]!.bankText).toBe("Example Cafe");
    const alike = await build({ lines: [...TYPED(), bank("03.10.2026", "Kiosk", "€4.00")] });
    keep(alike, OURS);
    expect((await offerAfter(alike, { category: "Supplies" })).offer!.rules[0]!.bankText).toBe("Example Cafe");
  });

  it("reads each export once, and none when the offer is asked again", async () => {
    const built = await build({ lines: TYPED() });
    const count = keep(built, OURS);
    const opened = await offerAfter(built, { category: "Supplies" });
    await asked(built, opened, { bankText: "CAFE" });
    await offerAfter(built, { category: "Travel" });
    expect(count.reads).toBe(1);
  });

  it("cuts the bank's text before a bank identifier, and sends none", async () => {
    const built = await build({ lines: TYPED() });
    keep(built, booking("03.10.2026", `CAFE NORD ${IBAN}`, -400));
    const { offer } = await offerAfter(built, { category: "Supplies" });
    expect(offer!.rules[0]).toMatchObject({ bankText: "CAFE NORD", refusals: [] });
    expect(JSON.stringify(offer!.rules)).not.toMatch(/\d{8}/);
  });

  it("goes by the Vendor when Drive can't be read", async () => {
    const built = await build({ lines: TYPED() });
    keep(built, OURS);
    built.fakes.drive.listFiles = () => Promise.reject(new Error("Drive is down"));
    expect((await offerAfter(built, { category: "Supplies" })).offer!.rules[0]!.bankText).toBe("Example Cafe");
  });
});

describe("a payment in or out", () => {
  const TRAVEL = { category: "Travel" };

  it("isn't asked about when the import record says it", async () => {
    const { offer, says } = await offerAfter(await build(), TRAVEL);
    expect([offer!.side, says, offer!.rules[0]!.sets]).toEqual([null, [], ["category"]]);
  });

  it("has to be chosen when nothing says it and the Category can be for both, payments out first", async () => {
    const built = await build({ recorded: false });
    const opened = await offerAfter(built, TRAVEL);
    expect([opened.offer!.side, opened.says]).toEqual(["out", [CHOOSE_SIDE]]);
    expect(opened.offer!.rules).toMatchObject([{ category: "Travel", creditCategory: "", sets: ["category"] }]);

    const { body } = await ask(built, opened.offer!.id, { side: "in" });
    expect([body.offer!.side, body.says]).toEqual(["in", [CHOOSE_SIDE]]);
    expect(body.offer!.rules).toMatchObject([{ category: "", creditCategory: "Travel", sets: ["creditCategory"] }]);
    // The line itself still matches, whichever is chosen.
    expect(dates(body.offer!.rules[0]!.lines.category)![2]).toContain("03");
    expect((await ask(built, opened.offer!.id, {})).body).toEqual(opened);
  });
});

describe("the same offer asked again", () => {
  it("counts anew for a shorter bank text or another vendor, with no read of Google", async () => {
    const built = await build();
    const opened = await offerAfter(built, { category: "Supplies" });
    const count = counted(...sheets(built));
    const shorter = await asked(built, opened, { bankText: "Example" });
    expect(shorter.lines.category!.head).toBe("Matches 4 bank lines: 2 filled now, 1 proposed for you to check.");
    const longer = await asked(built, opened, { bankText: "Example Cafe Musterstadt", vendor: "Cafe Musterstadt" });
    expect(longer).toMatchObject({ bankText: "Example Cafe Musterstadt", vendor: "Cafe Musterstadt", says: [] });
    expect(dates(longer.lines.category)).toEqual(["07", "", ""]);
    // Each time from the offer as it opened, never on top of the last question.
    expect((await ask(built, opened.offer!.id, {})).body).toEqual(opened);
    expect(count.reads).toBe(0);
  });

  // The tool spreadsheet's tabs, its rule tabs and Settings; the finance sheet's tabs, all its months and its own import record.
  // Right after a save the last three come in the look the line and the months share.
  it("opens with 7 reads, and with 5 right after a save, where the line and the months take three of them too", async () => {
    const built = await build();
    await save(built, { category: "Supplies" });
    const count = counted(...sheets(built));
    await offerFor(built, { category: "Supplies" });
    expect(count.reads).toBe(5);
    built.fakes.clock.advance(3_000);
    await offerFor(built, { category: "Supplies" });
    expect(count.reads).toBe(5 + 7);
  });

  it("refuses a bank text that is empty, holds a bank reference or is a rule's already, and shows no lines", async () => {
    const built = await build();
    const opened = await offerAfter(built, { category: "Supplies" });
    const none = { category: null, tag: null };
    for (const [fields, field, sentence] of [
      [{ bankText: " " }, "Bank text starts with", "Fill in Bank text starts with."],
      [{ bankText: `Example ${IBAN}` }, "Bank text starts with", REFERENCE],
      [{ vendor: `Example ${IBAN}` }, "Vendor", REFERENCE],
      [
        { bankText: "example books" },
        "Bank text starts with",
        "A rule already has this bank text. Change that rule instead.",
      ],
    ] as const) {
      const rule = await asked(built, opened, fields);
      expect([rule.refusals, rule.lines]).toEqual([[{ field, sentence }], none]);
      expect(JSON.stringify(rule)).not.toMatch(/\d{8}/);
    }
  });

  it("cuts a vendor before a bank reference, and says so", async () => {
    const lines = [bank("03.10.2026", `Example Cafe ${IBAN}`, "€4.00")];
    const { offer } = await offerAfter(await build({ lines }), { category: "Supplies" });
    expect(offer!.rules).toMatchObject([
      {
        bankText: "Example Cafe",
        vendor: "Example Cafe",
        says: [
          "The bank text holds a reference number, so the rule matches the text before it.",
          "The Vendor holds a reference number, so the rule uses the text before it.",
        ],
      },
    ]);
    expect(JSON.stringify(offer!.rules)).not.toMatch(/\d{8}/);
  });

  it("keeps the bank text and vendor of a rule that is there", async () => {
    const built = await build();
    const opened = await offerAfter(built, { category: "Supplies" }, subject("08.10.2026", 800));
    expect(await asked(built, opened, { bankText: "EX", vendor: "Else" })).toEqual(opened.offer!.rules[0]);
  });

  it.each([[null], ["text"], [{ bankText: 7 }], [{ vendor: null }], [{ side: "both" }]])(
    "is 400 for %j",
    async (body) => {
      const built = await build();
      const { offer } = await offerAfter(built, { category: "Supplies" });
      expect(await ask(built, offer!.id, body)).toEqual({ status: 400, body: { error: NOT_AN_ASK } });
    },
  );
});

describe("an offer that has ended", () => {
  const ENDED = { status: 410, body: { error: OFFER_ENDED } };

  it("is one of ten minutes ago, and not a moment sooner", async () => {
    const built = await build();
    const { offer } = await offerAfter(built, { category: "Supplies" });
    built.fakes.clock.advance(OFFER_KEPT_MS - 1);
    expect((await ask(built, offer!.id, {})).status).toBe(200);
    built.fakes.clock.advance(1);
    expect(await ask(built, offer!.id, {})).toEqual(ENDED);
  });

  it("is a line's older one once it gets a newer, and stays when other lines get theirs", async () => {
    const built = await build();
    const first = await offerAfter(built, { category: "Supplies" });
    expect((await offerAfter(built, { category: "" }, subject("05.10.2026", 1500))).offer).toBeNull();
    const other = await offerAfter(built, { category: "Supplies" }, subject("08.10.2026", 800));
    expect(other.offer).not.toBeNull();
    expect((await ask(built, first.offer!.id, {})).status).toBe(200);
    const second = await offerAfter(built, { category: "Travel" });
    expect(await ask(built, first.offer!.id, {})).toEqual(ENDED);
    for (const { offer } of [second, other]) expect((await ask(built, offer!.id, {})).status).toBe(200);
  });

  it("is the oldest of more than ten", async () => {
    const lines = Array.from({ length: OFFERS_KEPT + 1 }, (_, i) =>
      bank(`${10 + i}.10.2026`, `Example Shop ${i}`, `€${i + 1}.00`),
    );
    const built = await build({ lines });
    const ids: string[] = [];
    for (let i = 0; i <= OFFERS_KEPT; i++) {
      const { offer } = await offerAfter(built, { category: "Supplies" }, subject(`${10 + i}.10.2026`, (i + 1) * 100));
      ids.push(offer!.id);
    }
    expect(await ask(built, ids[0]!, {})).toEqual(ENDED);
    expect((await ask(built, ids[1]!, {})).status).toBe(200);
  });

  it("is every one from before the app started again, and one that never was", async () => {
    const built = await build();
    const { offer } = await offerAfter(built, { category: "Supplies" });
    const { fakes, toolFolder } = built;
    expect(await ask(buildApp({ on: { fakes, toolFolder } }), offer!.id, {})).toEqual(ENDED);
    expect(await ask(built, "none", {})).toEqual(ENDED);
  });
});

describe("what it does to the sheets", () => {
  it("writes nothing, and answers while a run is going", async () => {
    const built = await build();
    await save(built, { category: "Supplies" });
    plantSupportRun(built.fakes);
    const [before, tabs] = [writes(built), structuredClone(sheets(built).map((s) => s.tabs.map((t) => t.grid)))];
    const opened = await offerFor(built, { category: "Supplies" });
    await asked(built, opened, { bankText: "Example" });
    expect([writes(built), sheets(built).map((s) => s.tabs.map((t) => t.grid))]).toEqual([before, tabs]);
  });

  it("leaves a line whose empty-looking cell holds a formula out of the count, as a rule never fills it", async () => {
    const built = await build();
    const grid = built.fakes.sheet(FINANCE).tab(OCTOBER).grid;
    grid[3]![CATEGORY] = cell("", { formula: true });
    grid[4]![TAG] = cell("", { formula: true });
    const { offer } = await offerAfter(built, { category: "Supplies", tags: ["Term 1"] });
    const { category, tag } = offer!.rules[0]!.lines;
    expect([dates(category)![0], dates(tag)![0]]).toEqual(["07", "05,06"]);
  });

  it("covers both years' finance sheets, from a line in either", async () => {
    const on = demoFakes();
    placeTestCopies(on.fakes.drive, PROGRAM, NEXT);
    await listSheets(on.fakes, TOOL, [2026, FINANCE], [2027, NEXT]);
    const built = await build({ on });
    const january = "(1) January 2027";
    const lines = [bank("04.01.2027", "Example Cafe", "€2.00"), bank("05.01.2027", "Example Cafe", "€3.00")];
    await on.fakes.sheet(NEXT).addTab(january, [HEADERS.map((h) => cell(h)), ...lines]);
    // Each sheet has the record of its own year.
    await recordLines(built, january, lines, NEXT);
    const months = ({ offer }: RuleOfferAnswer) => {
      const { filledNow, alreadyMatch } = offer!.rules[0]!.lines.category!;
      return [filledNow, alreadyMatch].map((g) => g.map((l) => l.month));
    };
    const [october, inJanuary] = ["October 2026", "January 2027"];
    const old = await offerAfter(built, { category: "Supplies" });
    expect(months(old)).toEqual([[october, october, inJanuary, inJanuary], [october]]);
    // No answer says where in the sheet a line is.
    expect(Object.keys(old.offer!.rules[0]!.lines.category!.filledNow[0]!)).toEqual([
      "vendor",
      "date",
      "amount",
      "month",
      "holds",
      "gives",
      "note",
    ]);
    const newer: RowSubject = { ...subject("04.01.2027", 200), tab: january };
    expect(months(await offerAfter(built, { category: "Supplies" }, newer))).toEqual([
      [october, october, inJanuary],
      [october, inJanuary],
    ]);
  });
});

describe("when the offer can't be worked out", () => {
  const none = { category: null, tag: null };

  it("says that the rules need fixing", async () => {
    const wrong = { "Bank text starts with": "EXAMPLE SHOP", Vendor: "Example Shop", Category: "Novels" };
    const built = await build({ rules: { ...RULES, Vendors: [BOOKS, wrong] } });
    const answer = await offerAfter(built, { category: "Supplies" });
    expect(answer).toEqual({ offer: null, why: none, says: [RULES_WRONG_NO_OFFER] });
    expect(problemsOf(built)).toEqual([]);
  });

  /** The line is saved, and Google can't be read when its offer is asked for. */
  const unread = async (built: Built) => {
    built.fakes.sheet(FINANCE).readTabs = async () => {
      throw new Error(`Sheets is down for ${IBAN}`);
    };
    await save(built, { category: "Supplies" });
    const res = await askOffer(built, CAFE, { category: "Supplies" });
    return { status: res.status, body: (await res.json()) as { error: string; problemId: string } };
  };

  it("is a 502 when Google can't be read, and the line is saved", async () => {
    const built = await build();
    const { status, body } = await unread(built);
    expect([status, body]).toEqual([502, { error: NO_OFFER_READ, problemId: expect.any(String) }]);
    expect(built.served).toEqual([expect.stringMatching(/^POST \/api\/lines\/:id\/offer: .*Error/)]);
    expect(built.served.join()).not.toContain("Sheets is down");
    expect(built.fakes.sheet(FINANCE).tab(OCTOBER).grid[1]![CATEGORY]!.text).toBe("Supplies");
  });

  it("keeps the failed read as a problem to report, which says that the line is saved", async () => {
    const built = await build();
    const { problemId: id } = (await unread(built)).body;
    const report = await reportOn(built, id);
    expect(report).toMatch(/^Where: Working out a rule offer$/m);
    expect(JSON.stringify([report, built.ctx.problems.get(id)])).not.toMatch(/Sheets is down|DE00|Example Cafe/);
    const stuck = (await (await get(built.app, `/api/problems/${id}`)).json()) as StuckView;
    expect(stuck).toMatchObject({
      title: "Working out a rule offer didn't work",
      kept: "The bank line is saved. Looking for a rule changed nothing.",
    });
  });
});
