// The demo program's own settings, made up: the sandbox fills its Settings with them, and demo:setup fills the demo
// environment's, so both demo worlds pass the check every writing run makes first. config.json has a key for the legal
// name alone, and a demo world never takes that one. And the blank Missing Receipt Form demo:setup uploads for the
// Blank form setting: a made-up page that says it is demo data, the same bytes every time. Pure: it builds bytes and writes nothing.

import type { Program } from "../../shared/program";
import { parseMoneyFormat } from "../../shared/program-format";
import type { RecordProgram } from "../../tools/receipts-inbox/record";
import { md5 } from "./documents";
import { A4, demoPdf } from "./pdf";
import type { DemoFile } from "./types";

/** Every value made up; support's email is on a domain reserved for examples (RFC 2606). */
export const DEMO_DETAILS = {
  programName: "Demo program",
  legalName: "Demo Program GmbH",
  bankStatementsFolder: "Bank statements",
  formLimitCents: 10000,
  signer: "The demo admin",
  supportName: "Demo support",
  supportEmail: "support@example.org",
} as const satisfies Partial<Program>;

/** The demo program as the command line's `record` has it: config.json gives no program name. */
export const DEMO_RECORD_PROGRAM: RecordProgram = {
  programName: null,
  legalName: DEMO_DETAILS.legalName,
  moneyFormat: parseMoneyFormat("€1,234.56")!,
  dateFormat: "DD.MM.YYYY",
};

export const DEMO_BLANK_FORM_NAME = "Missing Receipt Form (blank, demo).pdf";

/** The blank form: a one-page A4 PDF with the form's headings and empty fields. */
export async function demoBlankForm(): Promise<DemoFile> {
  const field = (label: string) => ({ text: `${label}: ______________________________` });
  const bytes = await demoPdf("Missing Receipt Form (blank, demo)", [
    {
      size: A4,
      lines: [
        { text: "Missing Receipt Form", size: 18, bold: true },
        { text: "Demo form for the ACU Int'l Books check. Not a real form." },
        { text: "" },
        field("Purchased from"),
        field("Date of transaction"),
        field("Amount"),
        field("Items purchased"),
        field("Business purpose"),
        field("Attendees"),
        field("Signed"),
        field("Date"),
      ],
    },
  ]);
  return { name: DEMO_BLANK_FORM_NAME, bytes, md5: md5(bytes) };
}
