// The items runs added, read from the tool spreadsheet's Needs attention tab. Reads only: the tab is found by its name
// among the tabs the Settings read already listed, and never made. One that isn't there costs no request.

import type { Context } from "hono";
import { resolveToolSpreadsheet } from "../../shared/config";
import { type ItemLine, ITEMS_TAB, readLines } from "../../shared/items/line";
import type { SheetsPorts } from "../../shared/ports";
import type { AppVariables } from "./app";
import { hasRecord, RECORD_TAB, type RecordLine, recordLines } from "../../shared/payment-side";
import { withoutFinished } from "./finished-years";
import type { ToolSeen } from "./program-source";
import type { AppContext } from "./routes";
import type { ReadPorts, Targets } from "./work-ports";

export { isTypedIn, LINE_TWICE, TYPED_IN_ITS_LINE } from "../../shared/items/line";

/** Why the list has no stored items, each one sentence. */
export const STORED_MISSING = {
  noTool: "The tool spreadsheet isn't set up, so only what the finance sheet shows is here.",
  unusable: "The tool spreadsheet can't be used, so only what the finance sheet shows is here.",
  noTab: "The tool spreadsheet has no Needs attention tab yet, so only what the finance sheet shows is here.",
  unreadable: "The Needs attention tab can't be read, so only what the finance sheet shows is here.",
} as const;

export interface StoredItems {
  /** The tab's lines, in its order. None when it isn't there or can't be read. */
  lines: ItemLine[];
  /** Why there are no lines to show; null when the tab was read. */
  missing: string | null;
  /** There may be lines that couldn't be read, so an item that isn't found may still be open. */
  unread: boolean;
  /** The error, when a tab that is there couldn't be read. */
  error?: unknown;
}

/** Never throws: the live items still show without the stored ones. `failed` gets what went wrong, for support. */
export async function readStoredItems(
  tool: ToolSeen,
  open: () => Promise<Pick<SheetsPorts, "readCells">>,
  failed: (err: unknown) => void,
): Promise<StoredItems> {
  if (tool.state === "none") return { lines: [], missing: STORED_MISSING.noTool, unread: false };
  if (tool.state === "unusable") return { lines: [], missing: STORED_MISSING.unusable, unread: true };
  if (!tool.tabs.includes(ITEMS_TAB)) return { lines: [], missing: STORED_MISSING.noTab, unread: false };
  try {
    return { lines: readLines(await (await open()).readCells(ITEMS_TAB)), missing: null, unread: false };
  } catch (err) {
    failed(err);
    return { lines: [], missing: STORED_MISSING.unreadable, unread: true, error: err };
  }
}

/**
 * The stored items for a request to this address, by its own `ports` when it gives them. What went wrong with them is told
 * to support, not to the page.
 */
export async function storedItems(
  ctx: AppContext,
  c: Context<{ Variables: AppVariables }>,
  address: string,
  ports?: Pick<ReadPorts, "openSheets">,
): Promise<StoredItems> {
  const { open, failed } = toolFor(ctx, c, address, ports);
  const stored = await readStoredItems(c.get("toolSeen"), open, (err) => failed("the Needs attention tab", err));
  return { ...stored, lines: withoutFinished(c.get("program"), stored.lines) };
}

/**
 * The import record's lines for a request to this address, when the tool spreadsheet has it; null when it doesn't. One
 * that can't be read is told to support and gives none: the months still show, and tell payments in as if there were no
 * record.
 */
export function recordInTool(
  ctx: AppContext,
  c: Context<{ Variables: AppVariables }>,
  address: string,
  ports: Pick<ReadPorts, "openSheets">,
): (() => Promise<RecordLine[]>) | null {
  const seen = c.get("toolSeen");
  if (seen.state !== "seen" || !seen.tabs.includes(RECORD_TAB)) return null;
  const { open, failed } = toolFor(ctx, c, address, ports);
  return async () => {
    try {
      return recordLines(await (await open()).readCells(RECORD_TAB));
    } catch (err) {
      failed("the import record", err);
      return [];
    }
  };
}

/**
 * The import records' lines from the finance sheets themselves, for while the tool spreadsheet has no record yet. The
 * finance sheets as one leave those tabs out (finance-sheets/join.ts), so each sheet is asked by itself.
 */
export async function recordsInSheets(
  ports: Pick<ReadPorts, "openSheets">,
  financeSheets: Targets["financeSheets"],
): Promise<RecordLine[]> {
  const records = await Promise.all(
    financeSheets.map(async ({ target }) => {
      const sheets = await ports.openSheets(target);
      return hasRecord(await sheets.listTabs()) ? recordLines(await sheets.readCells(RECORD_TAB)) : [];
    }),
  );
  return records.flat();
}

function toolFor(
  { opts, portsFor, dropPorts, settings, problems }: AppContext,
  c: Context<{ Variables: AppVariables }>,
  address: string,
  ports?: Pick<ReadPorts, "openSheets">,
) {
  const program = c.get("program");
  return {
    open: () =>
      (ports ?? portsFor(program)).openSheets(resolveToolSpreadsheet(program, { production: settings.production() })),
    failed: (what: string, err: unknown): void => {
      dropPorts(program);
      opts.log(`${address}: ${what}: ${problems.errorLine(err)}`);
    },
  };
}
