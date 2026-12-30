// The Missing Receipt Form's card and its PDF through the app's HTTP API, in-process on the fakes: what each line gets, what
// it costs in reads, and that neither writes anything. Filing one is tests/app-form-action.test.ts's, and what a form says
// tests/receipts-inbox-form-plan.test.ts's. Synthetic data only.

import { describe, expect, it } from "vitest";
import type { FormLineName } from "../src/app/api";
import { NOT_A_FORM } from "../src/app/server/forms";
import { FORMS_FAILED, NOT_LINES } from "../src/app/server/routes/forms";
import type { CsvBooking } from "../src/sandbox/demo-data/bank-csv";
import { bankCsv } from "../src/sandbox/demo-data/bank-csv";
import { cell, sheetRow } from "../src/sandbox/fakes/sheets";
import { bankStatementsPath, resolveDriveTarget } from "../src/shared/config";
import { LEDGER_TAB } from "../src/shared/import-record";
import { SETTINGS_TAB } from "../src/shared/settings";
import { ASKS_PAYMENT } from "../src/tools/receipts-inbox/form-plan";
import { FORM_SAYS } from "../src/tools/receipts-inbox/records";
import { FINANCE, plantSupportRun, post, PROGRAM, TOOL } from "./helpers/app-context";
import { ACCOUNT, booking } from "./helpers/bank-import";
import {
  BAKERY_LINE,
  BOOKS_LINE,
  bothYears,
  type FormsApp,
  formsApp,
  lineOf,
  NEXT,
  PIANO_LINE,
  TRAMS_LINE,
  TYPED,
} from "./helpers/forms-app";
import { recordGrid } from "./helpers/form-world";
import { pageTexts } from "./helpers/pdf-marks";
import { reportOn } from "./helpers/problem-report";
import { NOVEMBER, OCTOBER } from "./helpers/receipts-app";
import { fillSettings } from "./helpers/settings";

const row = ({ fakes }: FormsApp, at: number) => fakes.sheet(FINANCE).tab(OCTOBER).grid[at]!;
const overLimit = (limit: string) =>
  `This payment is over the ${limit} limit for a Missing Receipt Form, so the vendor's receipt is needed.`;

/** The bank's booking of a card payment, used the day before. */
const card = (day: string, used: string, who: string, cents: number): CsvBooking => ({
  ...booking(day, who, -cents),
  type: "Debit",
  bookingText: `${who}//MUSTERSTADT/DE ${used}T10:26:40 Kartenzahlung`,
});

async function setting(w: FormsApp, values: Record<string, string>): Promise<void> {
  const tool = w.fakes.sheet(TOOL);
  tool.tabs = tool.tabs.filter((t) => t.title !== SETTINGS_TAB);
  await fillSettings(w.fakes, TOOL, PROGRAM, values);
}

describe("preparing", () => {
  it("gives a card for each line in the order asked, and one line's refusal is its own", async () => {
    const w = await formsApp();
    row(w, 1)[5] = cell("Receipt.pdf", { links: ["https://drive.google.com/file/d/another/view"] });
    const gone = lineOf(OCTOBER, "09.10.2026", 1234);
    const forms = await w.prepare(TRAMS_LINE, PIANO_LINE, gone, BAKERY_LINE, BOOKS_LINE);
    expect(forms).toEqual([
      {
        line: TRAMS_LINE,
        card: {
          filesTo: "Files to: Example Trams, 08.10.2026, €3.00, October",
          fixed: {
            purchasedFrom: "Example Trams",
            date: "08.10.2026",
            amount: "€3.00",
            signer: "The admin",
            signedOn: "14.11.2026",
          },
          asksPayment: ASKS_PAYMENT,
          paidBy: null,
          attendees: "",
          says: [],
          mark: expect.stringMatching(/^[a-z]{7}-[a-z]{7}$/) as string,
        },
        why: null,
      },
      { line: PIANO_LINE, card: null, why: overLimit("€100.00") },
      { line: gone, card: null, why: FORM_SAYS.lineGone },
      { line: BAKERY_LINE, card: null, why: "This payment has a receipt already." },
      { line: BOOKS_LINE, card: expect.objectContaining({ paidBy: null }) as object, why: null },
    ]);
  });

  it("tells money in, a cash withdrawal and a payment out with no export kept, and asks where nothing says it", async () => {
    const w = await formsApp();
    row(w, 2)[3] = cell("CASH WITHDRAW");
    const record = recordGrid([
      ["05.10.2026", "Example Bakery", "", 14],
      ["08.10.2026", "Example Trams", "", -3],
    ]);
    await w.fakes.sheet(TOOL).addTab(LEDGER_TAB, record);
    const garage = lineOf(OCTOBER, "07.10.2026", 3000);
    const forms = await w.prepare(BAKERY_LINE, BOOKS_LINE, TRAMS_LINE, garage);
    expect(forms.map(({ card, why }) => why ?? card!.asksPayment)).toEqual([
      "This is money in. A Missing Receipt Form is only for a payment out.",
      "This is a cash withdrawal. It needs no receipt, and so no form.",
      null,
      ASKS_PAYMENT,
    ]);
  });

  it("takes the bank's words from a booking only when the vendor or a vendor rule has its name", async () => {
    const cardWith = async (vendors: Record<string, string>[]) => {
      const w = await formsApp();
      await w.rules({ Vendors: vendors });
      w.keepExport(card("05.10.2026", "2026-10-03", "BKRY 12", 1400));
      const { paidBy, asksPayment, fixed } = (await w.prepare(BAKERY_LINE))[0]!.card!;
      return [fixed.purchasedFrom, fixed.date, paidBy, asksPayment];
    };
    expect(await cardWith([])).toEqual(["Example Bakery", "05.10.2026", null, ASKS_PAYMENT]);
    const rule = { "Bank text starts with": "BKRY", Vendor: "Example Bakery" };
    expect(await cardWith([rule])).toEqual(["Example Bakery (BKRY 12)", "03.10.2026", "card", null]);
  });

  it("says so when the blank form isn't in Google Drive, before anything is typed", async () => {
    const w = await formsApp();
    const { drive } = w.fakes;
    drive.files = drive.files.filter((f) => f.id !== "demo-blank-form");
    expect((await w.prepare(BAKERY_LINE))[0]).toMatchObject({ card: null, why: FORM_SAYS.noBlankForm });
  });

  it("goes by the limit and the attendee terms in Settings", async () => {
    const w = await formsApp();
    await setting(w, { "Missing Receipt Form limit": "€13.99", "Attendee terms": "Example group" });
    const [bakery, trams] = await w.prepare(BAKERY_LINE, TRAMS_LINE);
    expect(bakery).toMatchObject({ card: null, why: overLimit("€13.99") });
    expect(trams!.card!.attendees).toBe("Example group");
  });

  it("with the bank's export kept, says how it was paid, when, and what the bank calls the vendor", async () => {
    const w = await formsApp();
    w.keepExport(
      card("05.10.2026", "2026-10-03", "EXAMPLE BAKERY 03", 1400),
      booking("06.10.2026", "EXAMPLE BOOKS", -2000),
      booking("08.10.2026", "EXAMPLE TRAMS", 300),
    );
    const [bakery, books, trams] = await w.prepare(BAKERY_LINE, BOOKS_LINE, TRAMS_LINE);
    expect(bakery!.card).toMatchObject({
      paidBy: "card",
      fixed: { purchasedFrom: "Example Bakery (EXAMPLE BAKERY 03)", date: "03.10.2026" },
    });
    expect(books!.card).toMatchObject({ paidBy: "transfer", fixed: { date: "06.10.2026" } });
    // Only the bank says that it is a refund.
    expect(trams!.why).toBe("This is money in. A Missing Receipt Form is only for a payment out.");
  });

  it("reads an export that came in since, and goes without one that Drive doesn't give", async () => {
    const w = await formsApp();
    const paidBy = async () => (await w.prepare(BAKERY_LINE))[0]!.card!.paidBy;
    expect(await paidBy()).toBeNull();
    w.keepExport(card("05.10.2026", "2026-10-03", "EXAMPLE BAKERY 03", 1400));
    const { readBytes } = w.fakes.drive;
    w.fakes.drive.readBytes = () => Promise.reject(Object.assign(new Error("Drive is down"), { status: 503 }));
    expect(await paidBy()).toBeNull();
    w.fakes.drive.readBytes = readBytes;
    expect(await paidBy()).toBe("card");
  });

  it("finds each line in its own year's sheet, and December's booking in an export that ends in January", async () => {
    const w = await formsApp();
    const { december, january } = await bothYears(w);
    const { drive } = w.fakes;
    const folder = drive.addPath(bankStatementsPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), 2027, "Bank statements"));
    const kept = [
      card("29.12.2026", "2026-12-28", "EXAMPLE FLORIST", 4711),
      booking("04.01.2027", "EXAMPLE FLORIST", -4711),
    ];
    drive.putFile(folder, "export.csv", new TextEncoder().encode(bankCsv(ACCOUNT, kept)), "text/csv");

    const [jan, dec, wrong] = await w.prepare(january, december, { ...january, year: 2026 });
    expect(jan).toMatchObject({
      line: january,
      card: { filesTo: "Files to: Example Florist, 04.01.2027, €47.11, January", paidBy: "transfer" },
    });
    expect(dec).toMatchObject({
      line: december,
      card: { filesTo: "Files to: Example Florist, 29.12.2026, €47.11, December", paidBy: "card" },
    });
    expect(wrong).toMatchObject({ card: null, why: FORM_SAYS.lineGone });
  });

  it("reads each tab once for ten lines, and the year's exports once", async () => {
    const w = await formsApp();
    const days = [1, 2, 3, 4, 5].map((n) => `0${n}.11.2026`);
    const november = days.map((date) => sheetRow({ date, vendor: "Example Cafe", amount: "€5.00" }));
    await w.fakes.sheet(FINANCE).addMonth(NOVEMBER, november);
    w.keepExport(...days.map((day) => booking(day, "EXAMPLE CAFE", -500)));
    const lines = [
      ...days.map((date) => lineOf(NOVEMBER, date, 500)),
      ...[BAKERY_LINE, BOOKS_LINE, TRAMS_LINE, PIANO_LINE, lineOf(OCTOBER, "20.10.2026", 950)],
    ];
    await w.prepare(lines[0]!);
    w.calls();

    const forms = await w.prepare(...lines);
    expect(forms.map((f) => f.card !== null)).toEqual(lines.map((l) => l !== PIANO_LINE));
    const calls = Object.entries(w.calls());
    const of = (service: string) => Object.fromEntries(calls.filter(([call]) => call.startsWith(service)));
    // Two tabs, however many lines are on them. The export's text is there from the first time.
    expect(of("finance")).toEqual({ "finance.listTabs": 1, "finance.readTabs": 2 });
    expect(of("drive")).toMatchObject({ "drive.listFiles": 1 });
    expect(of("drive")).not.toHaveProperty("drive.readBytes");
  });

  it("says so on every line when the signature isn't on this Mac, or can't be used", async () => {
    const w = await formsApp();
    w.mac.signature = null;
    const why = async () => (await w.prepare(BAKERY_LINE, PIANO_LINE)).map((f) => f.why);
    expect(await why()).toEqual([FORM_SAYS.noSignature, overLimit("€100.00")]);
    w.mac.signature = Buffer.from("no picture");
    expect(await why()).toEqual([FORM_SAYS.badSignature, overLimit("€100.00")]);
  });
});

describe("a preview", () => {
  it("gives the signed form with what was typed, and files nothing", async () => {
    const w = await formsApp();
    const { status, pdf } = await w.preview({ line: BAKERY_LINE, ...TYPED, attendees: "Twelve children" });
    expect(status).toBe(200);
    expect((await pageTexts(pdf!)).map((t) => t.text)).toEqual([
      "October 5th, 2026",
      "€14.00",
      "Example Bakery",
      "Bread rolls and cakes",
      "Breakfast for the craft morning",
      "Twelve children",
      "The admin",
      "November 14th, 2026",
      expect.stringMatching(/^Filled in by Demo program \(.+\) on 14\.11\.2026\. Not a document from the vendor\.$/),
    ]);
    expect(w.forms()).toEqual([]);
  });

  it.each<[string, object, string, string | undefined]>([
    ["Items that don't fit", { items: "Tea\nTea\nTea\nTea" }, "The text in Items doesn't fit", "items"],
    ["no Items", { items: " " }, "Type what was bought in Items.", "items"],
    ["a letter the form can't print", { purpose: "Łucja's day" }, `The form can't print "Ł"`, "purpose"],
    ["Attendees that don't fit", { attendees: "A\nB\nC\nD" }, "The text in Attendees doesn't fit", "attendees"],
    ["nothing on how it was paid", { paidBy: undefined }, "Select how it was paid.", "paidBy"],
    ["nothing on whether it was a payment", { isPayment: undefined }, ASKS_PAYMENT, "isPayment"],
    ["a line over the limit", { line: PIANO_LINE }, overLimit("€100.00"), undefined],
    ["a line that is gone", { line: { ...BAKERY_LINE, year: 2025 } }, FORM_SAYS.lineGone, undefined],
  ])("says what is wrong and names the field that was typed: %s", async (_, over, says, field) => {
    const w = await formsApp();
    const { status, body } = await w.preview({ line: BAKERY_LINE, ...TYPED, ...over });
    expect([status, body]).toEqual([422, { error: expect.stringContaining(says) as string, ...(field && { field }) }]);
  });

  it("needs no pick where the bank says how it was paid, and goes by the bank and not by the pick", async () => {
    const w = await formsApp();
    w.keepExport(card("05.10.2026", "2026-10-03", "EXAMPLE BAKERY 03", 1400));
    const { status, pdf } = await w.preview({ line: BAKERY_LINE, ...TYPED, paidBy: undefined });
    expect(status).toBe(200);
    expect((await pageTexts(pdf!))[0]!.text).toBe("October 3rd, 2026");
  });

  it("goes in the year that was named", async () => {
    const w = await formsApp();
    const { january } = await bothYears(w);
    const { pdf } = await w.preview({ line: january, ...TYPED });
    expect((await pageTexts(pdf!))[0]!.text).toBe("January 4th, 2027");
  });
});

describe("both", () => {
  const ASKING: [string, (w: FormsApp) => Promise<unknown>][] = [
    ["preparing", (w) => w.prepare(BAKERY_LINE, PIANO_LINE)],
    ["a preview", (w) => w.preview({ line: BAKERY_LINE, ...TYPED })],
  ];

  it.each(ASKING)("write and log nothing, also while a run is going: %s", async (_, ask) => {
    const w = await formsApp();
    w.keepExport(card("05.10.2026", "2026-10-03", "EXAMPLE BAKERY 03", 1400));
    plantSupportRun(w.fakes);
    const before = await w.everything();
    expect(await ask(w)).toBeTruthy();
    expect([await w.everything(), w.served]).toEqual([before, []]);
    for (const id of [FINANCE, NEXT, TOOL])
      expect([w.fakes.sheet(id).writes, w.fakes.sheet(id).batches]).toEqual([[], []]);
  });

  it("no answer holds a row number, a file's ID, a path on this Mac or anything of the signature", async () => {
    const w = await formsApp();
    const exportId = w.keepExport(card("05.10.2026", "2026-10-03", "EXAMPLE BAKERY 03", 1400));
    // A folder on this Mac, as Node names it when it can't read the picture.
    const path = "/Users/someone/data/signature.png";
    const answers: unknown[] = [
      await w.prepare(BAKERY_LINE, PIANO_LINE, lineOf(OCTOBER, "09.10.2026", 1234)),
      await w.preview({ line: PIANO_LINE, ...TYPED }),
    ];
    w.mac.signature = Object.assign(new Error(`EACCES: permission denied, open '${path}'`), { code: "EACCES", path });
    for (const [route, body] of [
      ["prepare", { lines: [BAKERY_LINE] }],
      ["preview", { line: BAKERY_LINE, ...TYPED }],
    ] as const) {
      const res = await post(w.app, `/api/forms/${route}`, body);
      expect(res.status).toBe(502);
      answers.push(await res.json());
    }
    expect(answers.at(-1)).toEqual({ error: FORMS_FAILED, problemId: expect.any(String) as string });
    const report = await reportOn(w, (answers.at(-1) as { problemId: string }).problemId);
    expect(report).toMatch(/^Where: Working out a Missing Receipt Form$/m);
    expect(report).not.toMatch(/\/Users|\.png|Example Bakery/);

    const { drive } = w.fakes;
    const ids = [exportId, FINANCE, TOOL, "demo-blank-form", ...drive.files.map((f) => f.id)];
    // The line's own key says "row:" with its tab, day and amount, and never a number of a row.
    const said = JSON.stringify(answers).replaceAll(`row:${OCTOBER}`, "");
    for (const id of ids) expect(said).not.toContain(id);
    expect(said).not.toMatch(/\brow|signature|\/Users|\.png/i);
    expect(w.served).toHaveLength(2);
    expect(w.served.join()).not.toMatch(/\/Users|\.png/);
  });

  it("refuse what isn't a request, and say which setting needs fixing", async () => {
    const w = await formsApp();
    const said = async (route: string, body: unknown) => {
      const res = await post(w.app, `/api/forms/${route}`, body);
      return [res.status, ((await res.json()) as { error: string }).error];
    };
    const noYear = { key: BAKERY_LINE.key } as FormLineName;
    for (const body of [null, {}, { lines: [] }, { lines: [BAKERY_LINE, noYear] }, { lines: BAKERY_LINE }])
      expect(await said("prepare", body)).toEqual([400, NOT_LINES]);
    for (const over of [
      { line: noYear },
      { items: 3 },
      { purpose: undefined },
      { paidBy: "gift" },
      { attendees: null },
      { isPayment: false },
    ])
      expect(await said("preview", { line: BAKERY_LINE, ...TYPED, ...over })).toEqual([400, NOT_A_FORM]);

    const broken = await formsApp();
    await setting(broken, { Signer: "" });
    const res = await post(broken.app, "/api/forms/prepare", { lines: [BAKERY_LINE] });
    expect([res.status, await res.text()]).toEqual([422, expect.stringContaining("Signer")]);
  });
});
