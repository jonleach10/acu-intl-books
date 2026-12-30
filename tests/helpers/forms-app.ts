// The receipts' app with a signature on this Mac and the blank form in Drive, for the Missing Receipt Form's routes. The blank
// form is an empty page and the signature a made-up picture. Synthetic data only.

import type {
  FormFiled,
  FormLineName,
  FormNotFiled,
  FormRefused,
  PreparedForm,
  PreparedForms,
} from "../../src/app/api";
import { sheetRow } from "../../src/sandbox/fakes/sheets";
import { monthFolderPath, resolveDriveTarget } from "../../src/shared/config";
import { FINANCE, post, PROGRAM, readLog, TOOL } from "./app-context";
import { PNG } from "./attachment-files";
import { letterPdf } from "./form-world";
import { OCTOBER, type ReceiptsApp, receiptsApp } from "./receipts-app";
import { listSheets, placeTestCopies } from "./settings";

export const NEXT = "demo-2027";
export const [DECEMBER, JANUARY] = ["(12) December 2026", "(1) January 2027"];

export const lineOf = (tab: string, date: string, cents: number, place = 1): FormLineName => ({
  year: Number(tab.slice(-4)),
  key: `row:${tab}|${date}|${cents}|${place}`,
});
export const BAKERY_LINE = lineOf(OCTOBER, "05.10.2026", 1400);
export const BOOKS_LINE = lineOf(OCTOBER, "06.10.2026", 2000);
export const TRAMS_LINE = lineOf(OCTOBER, "08.10.2026", 300);
/** One cent over the limit. */
export const PIANO_LINE = lineOf(OCTOBER, "21.10.2026", 10001);

export const TYPED = {
  items: "Bread rolls and cakes",
  purpose: "Breakfast for the craft morning",
  paidBy: "card",
  isPayment: true,
};

export interface FormsApp extends ReceiptsApp {
  /** What this Mac has for a signature: the picture, none, or what reading it throws. */
  mac: { signature: Uint8Array | null | Error };
  prepare(...lines: FormLineName[]): Promise<PreparedForm[]>;
  /** The mark on a line's card. */
  markOf(line: FormLineName): Promise<string>;
  preview(body: object): Promise<{ status: number; pdf: Uint8Array | null; body: FormRefused | null }>;
  approve(body: object): Promise<{ status: number; body: FormFiled & FormNotFiled }>;
  /** The forms in Drive, each by its name and its folder's. */
  forms(): string[][];
  /** Every spreadsheet, file, folder and upload, and the log. */
  everything(): Promise<string>;
}

/** October as receiptsApp has it, and one payment over the limit, on 14.11.2026. */
export async function formsApp(): Promise<FormsApp> {
  const mac: FormsApp["mac"] = { signature: PNG };
  const w = await receiptsApp(undefined, {
    signature: async () => {
      if (mac.signature instanceof Error) throw mac.signature;
      return mac.signature;
    },
  });
  const { fakes, app, toolFolder } = w;
  const { drive } = fakes;
  fakes
    .sheet(FINANCE)
    .tab(OCTOBER)
    .grid.push(sheetRow({ date: "21.10.2026", vendor: "Example Pianos", amount: "€100.01" }));
  const blank = await letterPdf();
  // The file that the demo's Blank form setting names.
  Object.assign(drive.putFile(drive.addPath(["Demo forms"]), "Blank form.pdf", blank), { id: "demo-blank-form" });
  drive.bytes.set("demo-blank-form", blank);

  const prepare: FormsApp["prepare"] = async (...lines) => {
    const res = await post(app, "/api/forms/prepare", { lines });
    if (res.status !== 200) throw new Error(`${res.status}: ${await res.text()}`);
    return ((await res.json()) as PreparedForms).forms;
  };
  return {
    ...w,
    mac,
    prepare,
    async markOf(line) {
      const [form] = await prepare(line);
      if (form!.card === null) throw new Error(form!.why);
      return form!.card.mark;
    },
    async preview(body) {
      const res = await post(app, "/api/forms/preview", body);
      const isPdf = res.headers.get("content-type") === "application/pdf";
      return {
        status: res.status,
        pdf: isPdf ? new Uint8Array(await res.arrayBuffer()) : null,
        body: isPdf ? null : ((await res.json()) as FormRefused),
      };
    },
    async approve(body) {
      const res = await post(app, "/api/forms/approve", body);
      return { status: res.status, body: (await res.json()) as FormFiled & FormNotFiled };
    },
    forms: () => drive.files.filter((f) => f.name.includes("_MDR")).map((f) => [f.name, drive.folderName(f.folderId)]),
    async everything() {
      const sheets = [FINANCE, NEXT, TOOL].map((id) => fakes.sheet(id).tabs.map((t) => [t.title, t.grid]));
      const { rows } = await readLog(fakes, toolFolder);
      return JSON.stringify([sheets, drive.files, drive.folders, drive.uploads.length, rows]);
    },
  };
}

/** Opens 2027's sheet beside 2026's, on 20 January, each with a payment to the same florist and its month's folder. */
export async function bothYears(w: FormsApp): Promise<{ december: FormLineName; january: FormLineName }> {
  const { fakes } = w;
  await fakes.clock.advance(67 * 24 * 60 * 60_000);
  const florist = (date: string) => [sheetRow({ date, vendor: "Example Florist", amount: "€47.11" })];
  await fakes.sheet(FINANCE).addMonth(DECEMBER, florist("29.12.2026"));
  await fakes.sheet(NEXT).addMonth(JANUARY, florist("04.01.2027"));
  placeTestCopies(fakes.drive, PROGRAM, NEXT);
  await listSheets(fakes, TOOL, [2026, FINANCE], [2027, NEXT]);
  const target = resolveDriveTarget(PROGRAM, {});
  fakes.drive.addPath(monthFolderPath(PROGRAM, target, 2026, 12));
  fakes.drive.addPath(monthFolderPath(PROGRAM, target, 2027, 1));
  return { december: lineOf(DECEMBER, "29.12.2026", 4711), january: lineOf(JANUARY, "04.01.2027", 4711) };
}
