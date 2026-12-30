// A Missing Receipt Form's click on the file step's small program: it looks, checks and writes as the app's single action
// will, on ports of its own through the log. The blank form is an empty page and the signature a made-up picture, so no test
// needs the organisation's form or anybody's signature. Synthetic data only.

import { PDFDocument } from "pdf-lib";
import { cell, headerRow } from "../../src/sandbox/fakes/sheets";
import { LEDGER_HEADER, LEDGER_TAB } from "../../src/shared/import-record";
import type { Ports } from "../../src/shared/ports";
import type { VendorNames } from "../../src/shared/reading/free/vendors";
import { adminOverwrite } from "../../src/shared/write-path/admin-overwrite";
import { withLog } from "../../src/shared/write-path/run";
import type { FormBooking } from "../../src/tools/receipts-inbox/form-plan";
import {
  checkForm,
  type CheckedForm,
  type FiledForm,
  fileForm,
  type FormAsk,
  type FormOn,
  previewForm,
} from "../../src/tools/receipts-inbox/records";
import { PNG } from "./attachment-files";
import { type HandWorld, handWorld, lineAt, onOf } from "./by-hand-world";
import { type Line, OCTOBER } from "./file-step-world";
import { DEMO_PERSON, demoContext } from "./log-rows";
import { folderPaths } from "./scan-files";

export const TYPED = {
  items: "Bread rolls and cakes",
  purpose: "Breakfast for the craft morning",
  paidBy: "card",
  isPayment: true,
} as const;

export interface FormWorld extends HandWorld {
  /** The picture on this Mac; null when none is installed. */
  signature: Uint8Array | null;
  bookings: FormBooking[];
  rules: VendorNames[];
}

/** A one-page US Letter PDF: it passes for the blank form. */
export async function letterPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return doc.save();
}

/** October with these lines, its month's folder, the blank form in Drive and a signature on this Mac. */
export async function formWorld(lines: Line[], { hasFolder = true } = {}): Promise<FormWorld> {
  const w = await handWorld(lines);
  const blank = w.drive.putFile(w.drive.addPath(["Demo forms"]), "Blank form.pdf", await letterPdf());
  if (hasFolder) for (const [, path] of folderPaths(w)) w.drive.addPath(path);
  const program = {
    ...w.program,
    programName: "Example Program",
    legalName: "Example Program GmbH",
    formLimitCents: 10000,
    signer: "Alex Example",
    attendeeTerms: "Example group",
    blankForm: blank.id,
  };
  return { ...w, program, signature: PNG, bookings: [], rules: [] };
}

export const formOn = (w: FormWorld, ports: Pick<Ports, "openSheets" | "openDrive" | "now"> = w.ports): FormOn => ({
  ...onOf(w, ports),
  signature: async () => w.signature,
  bookings: async () => w.bookings,
  rules: async () => w.rules,
});

export const askFor = (w: FormWorld, row = 2, typed: Partial<FormAsk["typed"]> = {}): FormAsk => ({
  line: lineAt(w, OCTOBER, row),
  typed: { ...TYPED, ...typed },
});

/** As the admin saw the form; "none" for one that can't be made. */
export async function markOf(w: FormWorld, ask: FormAsk): Promise<string> {
  const preview = await previewForm(w.ports, formOn(w), ask);
  return preview.ok ? preview.offer.mark : "none";
}

/** October's import record with these lines, each with its amount as the bank has it: below 0 for a payment out. */
export const recordGrid = (lines: readonly [...Line, number][]) => [
  headerRow([...LEDGER_HEADER]),
  ...lines.map(([date, vendor, , amount], i) =>
    [`line ${i}`, date, "", vendor, OCTOBER, "2026-11-01T09:00:00.000Z", "made-up.csv", ""].map((text, col) =>
      col === 2 ? cell(`€${amount.toFixed(2)}`, amount) : cell(text),
    ),
  ),
];

/** Puts these in the import record. */
export async function importRecord(w: FormWorld, on: "tool" | "finance", ...lines: [...Line, number][]): Promise<void> {
  await w.ports.sheet(w[on].id).addTab(LEDGER_TAB, recordGrid(lines));
}

/** One click. `between` runs after its check, just before its write; `ports` stand in for the program's. */
export async function approve(
  w: FormWorld,
  ask: FormAsk,
  { mark, between = () => {}, ports = w.ports }: { mark?: string; between?: () => unknown; ports?: Ports } = {},
): Promise<{ checked: CheckedForm; filed: FiledForm | null }> {
  const seen = mark ?? (await markOf(w, ask));
  const checked = await checkForm(ports, formOn(w, ports), ask, seen);
  if (!checked.ok) return { checked, filed: null };
  await between();
  const run = `20261114-1720${String(w.runs++).padStart(2, "0")}-a1b2c3`;
  const logged = withLog(ports, demoContext(w.tool, { run, via: "app", holdsLock: false, why: "A click" }));
  const filed = await fileForm(logged, formOn(w, ports), checked.go, {
    person: DEMO_PERSON,
    overwrite: adminOverwrite(checked.seen),
    folders: w.folders,
    whileLocked: async (make) => (w.isLocked ? { refused: "A run is going" } : { made: await make() }),
  });
  return { checked, filed };
}
