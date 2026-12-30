// No record and no form is made without the program's legal name: the installed app has none until its Settings are read,
// and a config.json may leave it out. What the two tools that need it say is in receipts-inbox-record-entry.test.ts and
// tool-setup-entry.test.ts. Synthetic data only.

import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { parseDate } from "../src/shared/dates";
import { checkLegalName } from "../src/shared/legal-name";
import { launchFromDataFolder, type Program } from "../src/shared/program";
import { planForm } from "../src/tools/receipts-inbox/form-plan";
import { buildMdrPdf, type FormValues } from "../src/tools/receipts-inbox/mdr";
import { buildRecordPdf, coverLines, type CoverSpec } from "../src/tools/receipts-inbox/record";
import { planRecord } from "../src/tools/receipts-inbox/record-plan";
import { readInboxRows } from "../src/tools/receipts-inbox/rows";
import { PNG } from "./helpers/attachment-files";
import { TEST_PROGRAM } from "./helpers/program";

const TODAY = parseDate("22.12.2026");
const DAY = parseDate("03.12.2026");
const NONE_YET = "The program has no legal name yet, so no record or form can be made.";
const EMPTY = { ok: false, why: "The Legal name setting is empty. Ask support to fill it in." };

const COVER: CoverSpec = {
  kind: "cash-payment",
  vendor: "Example Kiosk",
  date: DAY,
  amountCents: 840,
  paidBy: "cash",
  lines: [],
};
const FORM: FormValues = {
  vendor: "Example Kiosk",
  bankText: null,
  date: DAY,
  purchaseDate: DAY,
  amountCents: 840,
  paidBy: "card",
  items: "Paper cups",
  purpose: "Cups for the open day",
  attendees: "",
  signer: "Alex Example",
  signedOn: TODAY,
};
const LINE = readInboxRows(
  "(12) December 2026",
  [
    ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"],
    ["03.12.2026", "Example Kiosk", "€8.40", "", "", ""],
  ].map((row) => row.map((text) => cell(text))),
  "Amazon",
  { forTargets: true },
)[0]!;

/** All that an app with nothing but the name missing would need, so only the name can stop it. */
const filledIn = (program: Program): Program => ({
  ...program,
  formLimitCents: 10000,
  signer: "Alex Example",
  blankForm: "demo-blank-form",
});

describe.each<[string, Program]>([
  ["the installed app before a tool spreadsheet is picked", launchFromDataFolder(null)],
  ["the installed app before its Settings are read", launchFromDataFolder("demo-tool")],
  ["a config.json with no legalName", TEST_PROGRAM],
])("%s", (_when, program) => {
  it("has no legal name", () => {
    expect(program.legalName).toBe("");
  });

  it("makes no record: not the plan, the cover or the PDF", async () => {
    const plan = planRecord({
      kind: "cash-payment",
      payment: { from: "cash-details", vendor: "Example Kiosk", amountCents: 840, date: DAY },
      lines: [],
      attachments: { attachments: [], refused: [], warnings: [] },
      today: TODAY,
      program,
    });
    expect(plan).toEqual(EMPTY);
    expect(() => coverLines(COVER, TODAY, program)).toThrow(NONE_YET);
    await expect(buildRecordPdf(COVER, [], TODAY, program)).rejects.toThrow(NONE_YET);
  });

  it("makes no Missing Receipt Form: not the plan or the PDF, for the program or its name alone", async () => {
    const typed = { items: "Paper cups", purpose: "Cups for the open day", paidBy: "card" } as const;
    expect(
      planForm({
        line: LINE,
        moneyIn: false,
        booking: null,
        isIts: false,
        typed,
        today: TODAY,
        program: filledIn(program),
      }),
    ).toEqual(EMPTY);
    const blank = await PDFDocument.create();
    blank.addPage([612, 792]);
    const template = await blank.save();
    for (const by of [{ program, day: TODAY }, { legalName: program.legalName }])
      await expect(buildMdrPdf(FORM, template, PNG, by)).rejects.toThrow(NONE_YET);
  });
});

it("the same record and form are made once there is a name", async () => {
  const program = filledIn({ ...launchFromDataFolder("demo-tool"), legalName: "Example Program GmbH" });
  expect((await PDFDocument.load(await buildRecordPdf(COVER, [], TODAY, program))).getAuthor()).toBe(
    "Example Program GmbH",
  );
  const typed = { items: "Paper cups", purpose: "Cups for the open day", paidBy: "card" } as const;
  expect(planForm({ line: LINE, moneyIn: false, booking: null, isIts: false, typed, today: TODAY, program }).ok).toBe(
    true,
  );
});

describe("checkLegalName", () => {
  it.each([[undefined], [""], ["  "], ["PASTE_THE_PROGRAMS_LEGAL_NAME"]])(
    "names the key that config.json needs, when it gives %j",
    (legalName) => {
      expect(() => checkLegalName({ legalName })).toThrow(
        'No "legalName" in config.json. Add the program\'s legal name, such as "legalName": "Example Program GmbH", then run again. Nothing was written.',
      );
    },
  );

  it("lets a name through", () => {
    expect(() => checkLegalName({ legalName: "Example Program GmbH" })).not.toThrow();
  });
});
