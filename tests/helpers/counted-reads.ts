// Counts what the app asks Google to read, on the fakes: every call the real class would send as one request.

import type { FakeSheets } from "../../src/sandbox/fakes/sheets";

/** Counts the reads from now on. A read of several tabs at once is one. */
export function counted(...sheets: FakeSheets[]): { readonly reads: number } {
  const count = { reads: 0 };
  let inside = false;
  for (const sheet of sheets) {
    const listTabs = sheet.listTabs.bind(sheet);
    const readCells = sheet.readCells.bind(sheet);
    const readTabs = sheet.readTabs.bind(sheet);
    sheet.listTabs = () => {
      count.reads++;
      return listTabs();
    };
    sheet.readCells = (title, range) => {
      if (!inside) count.reads++;
      return readCells(title, range);
    };
    // The fake reads each tab by itself, all before its first await.
    sheet.readTabs = (titles) => {
      count.reads++;
      inside = true;
      const read = readTabs(titles);
      inside = false;
      return read;
    };
  }
  return count;
}
