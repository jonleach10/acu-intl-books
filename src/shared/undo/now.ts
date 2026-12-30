// Reads what an undo needs of the records as they are now, for the planner (plan.ts): the tabs, files, folders and email
// labels its changes touched, and nothing else. One exception: for a form whose filing stopped at its line, every month and
// Cash tab, since a person may have put it on any line since. It only reads.
//
// Something that isn't there any more, such as a tab, is null, and the planner then keeps its change. A file or folder in
// the trash counts as gone: Drive still gives it, but nobody finds it there. Anything Google couldn't give throws: an undo
// that guessed would keep a change for a reason that isn't so. Drive says the same of a file that is gone and of one this
// account can't open, so both are null.

import { hasCashLayout } from "../cash-book/layout";
import { SameFolderNameError, unlessGone } from "../google-errors";
import type { DrivePorts, GmailPorts, SheetsPorts } from "../ports";
import type { CellInfo } from "../sheet-cells";
import { parseMonthTab } from "../tabs";
import type { DriveNow, UndoNow, UndoReads } from "./plan";

type UndoSheets = Pick<SheetsPorts, "listTabs" | "readCells" | "readTabs">;

export interface NowPorts {
  /** The finance sheets as one, and the tool spreadsheet. */
  sheets: Record<"Finance sheet" | "Tool spreadsheet", () => Promise<UndoSheets>>;
  drive: () => Promise<Pick<DrivePorts, "parentOf" | "getFile" | "findFolder">>;
  gmail: () => Promise<Pick<GmailPorts, "getLabelIds" | "labelId">>;
}

/** What the caller knows of the program. */
export interface KnownNow extends Pick<UndoNow, "testCopy" | "inboxes" | "monthFolder" | "finishedYear"> {
  /** The program's name for the Duplicates folder in a year's folder. */
  duplicatesFolder: string;
}

/** Gmail's own labels, which are their own IDs. */
const OWN_LABELS = new Set(["INBOX", "UNREAD"]);

type Grid = readonly (readonly CellInfo[])[];

export async function readNow(reads: UndoReads, ports: NowPorts, known: KnownNow): Promise<UndoNow> {
  const cells = new Map<string, Grid>();
  let lineTabs: string[] | null = null;
  for (const where of ["Finance sheet", "Tool spreadsheet"] as const) {
    const wanted = reads.tabs.filter((t) => t.where === where);
    const isEveryLine = where === "Finance sheet" && reads.everyLine;
    if (wanted.length === 0 && !isEveryLine) continue;
    const sheets = await ports.sheets[where]();
    const there = new Set((await sheets.listTabs()).map((t) => t.title));
    if (isEveryLine) {
      lineTabs = [...there].filter((title) => parseMonthTab(title) !== null || hasCashLayout(title));
      // One request for each finance sheet, however many tabs it has.
      const read = lineTabs.length === 0 ? [] : await sheets.readTabs(lineTabs);
      for (const { title, cells: grid } of read) cells.set(`${where}\u0000${title}`, grid);
    }
    for (const { tab } of wanted) {
      const key = `${where}\u0000${tab}`;
      if (there.has(tab) && !cells.has(key)) cells.set(key, await sheets.readCells(tab));
    }
  }

  const files = new Map<string, DriveNow>();
  const gone = new Set<string>();
  const twice = new Set<string>();
  if (reads.files.length > 0 || reads.folders.length > 0) {
    const drive = await ports.drive();
    for (const id of reads.files) {
      const file = await unlessGone(async (): Promise<DriveNow | null> => {
        const { name, properties, appProperties, trashed } = await drive.getFile(id);
        if (trashed) return null;
        // A filing's move stores it on each page (receipts-inbox/run.ts).
        const { mergedInto } = appProperties;
        const folder = await drive.parentOf(id);
        return { name, properties: properties ?? {}, folder, ...(mergedInto === undefined ? {} : { mergedInto }) };
      });
      if (file !== null) files.set(id, file);
    }
    for (const id of reads.folders) {
      const folder = await unlessGone(() => drive.getFile(id));
      if (folder === null || folder.trashed) gone.add(id);
    }
    const years = new Set(reads.uploadsIn.flatMap((id) => files.get(id)?.folder ?? []));
    for (const year of years) {
      try {
        await drive.findFolder(year, known.duplicatesFolder);
      } catch (err) {
        if (!(err instanceof SameFolderNameError)) throw err;
        twice.add(year);
      }
    }
  }

  // On the test copy every label is kept whatever Gmail says, so Gmail isn't asked.
  const labels = new Map<string, readonly string[]>();
  const labelIds = new Map<string, string>();
  if (!known.testCopy && reads.messages.length > 0) {
    const gmail = await ports.gmail();
    for (const name of reads.labelNames) {
      const id = OWN_LABELS.has(name) ? name : await gmail.labelId(name);
      if (id !== null) labelIds.set(name, id);
    }
    for (const id of reads.messages) {
      const on = await unlessGone(() => gmail.getLabelIds(id));
      if (on !== null) labels.set(id, on);
    }
  }

  return {
    testCopy: known.testCopy,
    inboxes: known.inboxes,
    monthFolder: known.monthFolder,
    finishedYear: known.finishedYear,
    folderGone: (id) => gone.has(id),
    duplicatesTwice: (year) => twice.has(year),
    cells: (where, tab) => cells.get(`${where}\u0000${tab}`) ?? null,
    ...(lineTabs === null ? {} : { lineTabs }),
    file: (id) => files.get(id) ?? null,
    labels: (id) => labels.get(id) ?? null,
    labelId: (name) => labelIds.get(name) ?? null,
  };
}
