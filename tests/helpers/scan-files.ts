// What planScans is given, read off the fake Drive and the fake sheet after the tools have run: each folder's files with
// the tags the tools put on them, the month tabs' rows and the Cash tab's lines. No tool stores a decision or a reading
// on a file yet, so those come from the CLI's manifest, by file ID, as if they had been stored. Synthetic data only.

import { readCashBook } from "../../src/shared/cash-book/read";
import { fillTemplate, monthFolderPath, receiptsInboxPath, resolveDriveTarget } from "../../src/shared/config";
import type { Program } from "../../src/shared/program";
import { parseMonthTab } from "../../src/shared/tabs";
import type { FakeInboxDrive } from "../../src/sandbox/fakes/drive";
import type { FakeSheets } from "../../src/sandbox/fakes/sheets";
import type { Manifest } from "../../src/tools/receipts-inbox/manifest";
import { readInboxRows } from "../../src/tools/receipts-inbox/rows";
import type { ScanFile, ScanFolder, ScansInput } from "../../src/tools/receipts-inbox/scans";

/** Where the sandbox's pull keeps each scan on its in-memory disk. */
const LOCAL_DIR = "/sandbox/local/receipts-inbox";

export interface ScanWorld {
  drive: FakeInboxDrive;
  sheets: FakeSheets;
  program: Program;
  year: number;
}

export type Stored = Map<string, Pick<ScanFile, "decisions" | "read">>;

/** The path of a folder beside the inbox: Duplicates, Personal cards or Not business. */
export function besideInbox({ program, year }: ScanWorld, name: string): string[] {
  const { testFolder } = resolveDriveTarget(program, {});
  return [fillTemplate(program.yearFolderTemplate, year, 1), testFolder!, name];
}

export const folderPaths = (w: ScanWorld): [ScanFolder, string[]][] => {
  const target = resolveDriveTarget(w.program, {});
  return [
    ["inbox", receiptsInboxPath(w.program, target, w.year)],
    ...Array.from({ length: 12 }, (_, i): [ScanFolder, string[]] => [
      "month",
      monthFolderPath(w.program, target, w.year, i + 1),
    ]),
    ["duplicates", besideInbox(w, w.program.duplicatesFolder)],
    ["personal-cards", besideInbox(w, w.program.personalCardsFolder)],
    ["not-business", besideInbox(w, "Not business")],
  ];
};

/** Everything planScans takes, from Drive and the sheet as they are now, with `stored` on the files it names. */
export async function scansInput(w: ScanWorld, stored: Stored): Promise<ScansInput> {
  const files: ScanFile[] = [];
  for (const [folder, path] of folderPaths(w)) {
    for (const f of await w.drive.listFiles(w.drive.addPath(path))) {
      const { gmailMessageId, part, receiptMd5, mergedInto } = f.appProperties;
      files.push({
        fileId: f.id,
        name: f.name,
        md5: f.md5Checksum ?? null,
        mimeType: f.mimeType ?? null,
        folder,
        later: false,
        fromInbox: receiptMd5 !== undefined,
        email: gmailMessageId === undefined ? null : { gmailMessageId, part: Number(part) },
        mergedInto: mergedInto ?? null,
        arrived: null,
        decisions: {},
        read: null,
        ...stored.get(f.id),
      });
    }
  }
  const rows: ScansInput["rows"][number][] = [];
  for (const { title } of w.sheets.tabs.filter((t) => parseMonthTab(t.title)))
    rows.push(...readInboxRows(title, await w.sheets.readCells(title), w.program.vendorName, { forTargets: true }));
  return { files, rows, cash: readCashBook(await w.sheets.readCells("Cash"), w.program), localDir: LOCAL_DIR };
}

/** What the CLI's manifest knows and no tool puts on a file, by file ID. */
export function storedFrom(manifest: Manifest): Stored {
  const idOf = new Map(manifest.entries.map((e) => [e.driveName, e.fileId]));
  const partOf = new Map(
    manifest.entries.flatMap((e) =>
      (e.parts ?? []).map((name, i) => [idOf.get(name)!, { fileId: e.fileId, place: i + 2 }] as const),
    ),
  );
  return new Map(
    manifest.entries.map((e) => [
      e.fileId,
      {
        read: e.read,
        decisions: {
          ...(e.target ? { target: e.target } : {}),
          ...(e.mdr ? { mdr: e.mdr } : {}),
          ...(e.parts ? { pages: e.parts.length + 1 } : {}),
          ...(partOf.has(e.fileId) ? { partOf: partOf.get(e.fileId)! } : {}),
          ...(e.duplicateOf ? { duplicateOf: idOf.get(e.duplicateOf)! } : {}),
          ...(e.discarded ? { discarded: e.discarded } : {}),
          ...(e.onSheet ? { onSheet: e.onSheet } : {}),
          ...(e.personalCard ? { personalCard: e.personalCard } : {}),
        },
      },
    ]),
  );
}

/**
 * What a manifest says of each scan, by file ID, with every other scan named by its ID too. A manifest names scans by
 * Drive name, and the CLI's keeps the name a scan had in the inbox, so the names themselves can't be compared.
 */
export function factsOf(manifest: Manifest): Record<string, Record<string, unknown>> {
  const idOf = (name: string): string => manifest.entries.find((e) => e.driveName === name)!.fileId;
  return Object.fromEntries(
    manifest.entries
      .map((e): [string, Record<string, unknown>] => [
        e.fileId,
        {
          status: e.status,
          read: e.read,
          md5: e.md5,
          source: e.source,
          target: e.target,
          mdr: e.mdr,
          discarded: e.discarded,
          onSheet: e.onSheet,
          personalCard: e.personalCard,
          duplicateOf: e.duplicateOf === undefined ? undefined : idOf(e.duplicateOf),
          parts: e.parts?.map(idOf),
          row: e.filed && `${e.filed.tab} ${e.filed.row}`,
          merged: e.filed?.merged?.fileId,
        },
      ])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}
