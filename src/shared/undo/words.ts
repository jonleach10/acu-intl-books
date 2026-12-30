// An undo's words. Pure.
// - A change is named by what it did and its row in words (vendor, date, amount, month), never a row number,
//   with the date and amount in the program's own formats. Its words never carry a bank identifier: they come from
//   the log, which scrubs them, and are scrubbed again.
// - A kept change's reason is ASCII-only, but for a row's own words in it: it reaches the log as its kept row's Why.

import { scrubBankIds } from "../bank-ids";
import { MONTH_NAMES, tryParseDate } from "../dates";
import { OPENED_HEADERS } from "../finance-sheets/list";
import { parseKey } from "../items/key";
import { KINDS } from "../items/kinds";
import { ITEMS_TAB } from "../items/line";
import { isReportFile } from "../log/format";
import { finishWords, shownWhy } from "../log/import-why";
import { folderId, type LogChange, type LogRow } from "../log/read";
import type { Program } from "../program";
import { formatDateFor, formatMoneyFor, moneyOf } from "../program-format";
import { parseMonthTab } from "../tabs";
import { isBalanceAdded, isImportedRow, isItemCell, isItemLineAdded, isOpenedMonth } from "./handlers";
import type { KeptReason, LeftInMonth, UndoStep } from "./plan";

/** What the words need of a program: how it shows dates and money. */
export type WordsProgram = Pick<Program, "dateFormat" | "moneyFormat">;

/** A row in words, "Example Shop, 01.10.2026, €12.50, October", from its logged Row is and tab; null without one. */
export function rowWords(rowIs: string, tab: string, program: WordsProgram): string | null {
  const parts = rowIs.split(" · ");
  if (parts.length !== 3) return null;
  const [date = "", vendor = "", amount = ""] = parts;
  const day = tryParseDate(date.trim());
  const cents = moneyOf(program).tryParse(amount);
  const month = parseMonthTab(tab);
  return [
    vendor.trim(),
    day === null ? date.trim() : formatDateFor(program, day),
    cents === null ? amount.trim() : formatMoneyFor(program, cents),
    month === null ? "" : MONTH_NAMES[month.month - 1]!,
  ]
    .filter((p) => p !== "")
    .join(", ");
}

/** A change in words, and what one like it is called. */
export interface ChangeWords {
  /** What it did: "Filed the receipt for Example Shop, 01.10.2026, €12.50, October". */
  words: string;
  /** Its kind of change: two changes of one kind can be counted together. A key, never shown. */
  kind: string;
  /** `n` more changes of its kind, two or more: "Filed 13 more receipts". */
  more(n: number): string;
}

/** What a change did, in words, for the preview and the list of changes. */
export function changeWords(change: LogChange, program: WordsProgram): string {
  return describeChange(change, program).words;
}

/** What a change did, its kind, and the words that count more of that kind. */
export function describeChange(change: LogChange, program: WordsProgram): ChangeWords {
  const { words, kind, more } = describe(change, program);
  // A problem report's file keeps its name, as in the log.
  const report = change.rows.map(nameOf).find(isReportFile);
  return {
    words: report === undefined ? scrubBankIds(words) : words.split(report).map(scrubBankIds).join(report),
    kind,
    more: (n) => scrubBankIds(more(n.toLocaleString("en-US"))),
  };
}

interface Described {
  words: string;
  kind: string;
  more: (n: string) => string;
}

function describe(change: LogChange, program: WordsProgram): Described {
  const has = (kind: string) => change.rows.find((r) => r.kind === kind);
  // The cells it changed, not those of a row it added, nor an item's line: that has words of its own.
  const logged = change.targets.flatMap((t) =>
    t.kind === "cell" && t.first.kind === "cell" && !isItemCell(t.first) ? [t] : [],
  );
  // A change to a rule logs the rest of its row as it is. A masked value's exact form is "", so then what shows decides.
  const changed = logged.filter(
    ({ first, newest }) =>
      first.oldExact !== newest.newExact || (first.oldExact === "" && first.oldValue !== newest.newValue),
  );
  const cells = changed.length > 0 ? changed : logged;
  const row = firstRowWords(change, program);

  const finish = finishWords(change.why);
  if (finish !== null)
    return { words: finish, kind: "import finished", more: (n) => `Finished ${n} more parts of stopped imports` };
  // The import before a tab: one Change holds its bank lines and the month tabs it makes for them.
  if (change.rows.some(isImportedRow)) {
    const tabs = [...new Set(change.rows.flatMap((r) => (r.kind === "row added" ? [r.tab] : [])))];
    // With its year: around New Year one file's lines go into two.
    const months = tabs.flatMap((t) => {
      const month = parseMonthTab(t);
      return month === null ? [] : [`${MONTH_NAMES[month.month - 1]!} ${month.year}`];
    });
    return {
      words: months.length === 0 ? "Imported bank lines" : `Imported bank lines into ${listed(months)}`,
      kind: "import",
      more: (n) => `Imported bank lines ${n} more times`,
    };
  }
  const tab = has("tab added");
  if (tab) return { words: `Made the ${tab.tab} tab`, kind: "tab", more: (n) => `Made ${n} more tabs` };
  if (has("file moved") && row !== null && cells.some((t) => t.newest.newExact.startsWith("chip:"))) {
    return { words: `Filed the receipt for ${row}`, kind: "filing", more: (n) => `Filed ${n} more receipts` };
  }
  const added = cells.filter(isBalanceAdded).length;
  if (added > 0) {
    // No count: the log has a line before it lands, and not every one of them may have.
    const what = added > 1 ? "lines" : (row ?? "a line");
    return {
      words: `Added ${what} to the Cash tab`,
      kind: "cash lines",
      more: (n) => `Added lines to the Cash tab ${n} more times`,
    };
  }
  const opened = cells.find((t) => isOpenedMonth(t) && t.column === OPENED_HEADERS[0]);
  if (opened !== undefined) {
    const isOpening = opened.newest.newValue.trim() !== "";
    const month = parseMonthTab(isOpening ? opened.newest.newValue : opened.first.oldValue);
    const name = month === null ? "a month" : `${MONTH_NAMES[month.month - 1]!} ${month.year}`;
    return isOpening
      ? { words: `Opened ${name} for changes`, kind: "month opened", more: (n) => `Opened a month ${n} more times` }
      : { words: `Closed ${name}`, kind: "month closed", more: (n) => `Closed a month ${n} more times` };
  }
  if (cells.length > 0) {
    if (row !== null && cells.some((t) => t.column === "Receipt" && t.newest.newExact === "text:N/A")) {
      return {
        words: `Marked ${row} as needing no receipt`,
        kind: "no receipt",
        more: (n) => `Marked ${n} more rows as needing no receipt`,
      };
    }
    const columns = listed([...new Set(cells.map((t) => t.column))]);
    if (row !== null) {
      return {
        words: `Changed ${columns} for ${row}`,
        kind: `cells: ${columns}`,
        more: (n) => `Changed ${columns} for ${n} more rows`,
      };
    }
    const inTab = `Changed ${columns} in ${cells[0]!.tab}`;
    return { words: inTab, kind: `tab cells: ${inTab}`, more: (n) => `${inTab} ${n} more times` };
  }
  if (change.rows.some((r) => r.kind === "label" && r.what.trim() !== "")) {
    return { words: "Labelled an email", kind: "label", more: (n) => `Labelled ${n} more emails` };
  }
  const moved = has("file moved");
  if (moved) {
    const to = folderName(moved.to);
    return {
      words: `Moved ${nameOf(moved)} to ${to}`,
      kind: `move: ${to}`,
      more: (n) => `Moved ${n} more files to ${to}`,
    };
  }
  const uploaded = has("file uploaded");
  if (uploaded) {
    const to = folderName(uploaded.to);
    return {
      words: `Added ${nameOf(uploaded)} to ${to}`,
      kind: `add: ${to}`,
      more: (n) => `Added ${n} more files to ${to}`,
    };
  }
  const folder = has("folder made");
  if (folder)
    return { words: `Made the folder ${nameOf(folder)}`, kind: "folder", more: (n) => `Made ${n} more folders` };
  const properties = has("file properties");
  if (properties) {
    return {
      words: `Changed the details of ${nameOf(properties)}`,
      kind: "details",
      more: (n) => `Changed the details of ${n} more files`,
    };
  }
  if (change.rows.some(isItemCell)) return describeItem(change, program);
  return { words: change.why, kind: "other", more: (n) => `Made ${n} more changes` };
}

/** One item's line in a change: what the change did to it. */
type ItemDone = "Added" | "Labelled" | "Took the label off" | "Dismissed" | "Closed" | "Reopened" | "Changed";

/**
 * What a change did to needs-attention items, line by line. The cells that name a line are logged with every change to it,
 * though nothing in them changes, so they are what the item is called and never what was changed.
 */
function describeItem(change: LogChange, program: WordsProgram): Described {
  const lines = new Map<number, Map<string, LogRow>>();
  for (const t of change.targets) {
    if (t.kind !== "cell" || !isItemCell(t.first)) continue;
    const line = lines.get(t.row) ?? new Map<string, LogRow>();
    lines.set(t.row, line.set(t.column, t.newest));
  }
  const did = [...lines.values()].map(itemDone);
  // A change logged as one row for all its lines has no cell to say more.
  const done = did[0] ?? "Added";
  if (did.some((d) => d !== done)) {
    const words = `Changed ${did.length} needs-attention items`;
    return { words, kind: "items", more: (n) => `Changed needs-attention items ${n} more times` };
  }
  const kind = `item: ${done}`;
  if (done === "Added") {
    const words = did.length < 2 ? "Added a needs-attention item" : `Added ${did.length} needs-attention items`;
    return { words, kind, more: (n) => `Added ${n} more needs-attention items` };
  }
  const [first] = lines.values();
  const others = did.length < 2 ? "" : `, and ${did.length - 1} more`;
  const label = done === "Labelled" ? `: ${first!.get("Label")!.newValue.trim()}` : "";
  return {
    words: `${done} ${itemName(first!.get("Key")?.newValue ?? "", program)}${others}${label}`,
    kind,
    more: (n) => (done === "Took the label off" ? `Took ${n} more labels off` : `${done} ${n} more items`),
  };
}

/** By the cells the change wrote on the line. A cell it cleared is there, blank; one it left alone isn't. */
function itemDone(line: ReadonlyMap<string, LogRow>): ItemDone {
  const said = (column: string): string | undefined => line.get(column)?.newValue.trim();
  const added = [...line.values()].some(isItemLineAdded);
  if (said("Dismissed because")) return "Dismissed";
  if (said("Resolved")) return "Closed";
  if (said("Label")) return "Labelled";
  if (added) return "Added";
  if (said("Resolved") === "") return "Reopened";
  return said("Label") === "" ? "Took the label off" : "Changed";
}

/** An item by its Key: "the Missing Receipt item for 03.10.2026, €24.90, October". */
function itemName(keyText: string, program: WordsProgram): string {
  const key = parseKey(keyText);
  const kind = key === null ? undefined : KINDS.get(key.kind);
  if (key === null || kind === undefined) return "a needs-attention item";
  const { subject } = key;
  const month = subject.type === "row" ? parseMonthTab(subject.tab) : subject.type === "month" ? subject : null;
  const about = [
    ...(subject.type === "row" ? [formatDateFor(program, subject.date), formatMoneyFor(program, subject.cents)] : []),
    ...(month === null ? [] : [MONTH_NAMES[month.month - 1]!]),
  ].join(", ");
  return `the ${kind.name} item${about === "" ? "" : ` for ${about}`}`;
}

/** The words of the first row it wrote that the log has words for; null when it has none. */
function firstRowWords(change: LogChange, program: WordsProgram): string | null {
  const row = change.rows.find((r) => r.rowIs !== "");
  return row === undefined ? null : rowWords(row.rowIs, row.tab, program);
}

/** Why a later change of an action is kept with its first: what the first changed, never by a row number. */
function partOf(first: LogChange, program: WordsProgram): string {
  const tab = first.rows.find((r) => r.kind === "cell" && r.tab !== "")?.tab;
  const file = first.targets.find((t) => t.kind === "file" || t.kind === "property")?.first;
  const what =
    firstRowWords(first, program) ??
    (tab === undefined ? undefined : `a row in the ${tab} tab`) ??
    (file === undefined ? undefined : nameOf(file));
  return what === undefined ? "Part of a change that is kept" : `Part of the same change as ${scrubBankIds(what)}`;
}

/** "Receipt", "Receipt and Details", "Receipt, Category and Details". */
function listed(items: readonly string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** A file's name in a What, `<name> (<id>)`, without its ID. */
function nameOf(row: LogRow): string {
  return row.what.replace(/\s*\([^()]+\)$/, "");
}

/** A folder's own name in a From or To, `<path> [<id>]`: the path's last part. */
export function folderName(text: string): string {
  const path = folderId(text) === null ? text : text.replace(/\s*\[[^[\]]+\]$/, "");
  return path.split(" / ").pop()!.trim();
}

/** A row's Time in the log's own local time: its day in the program's date format, and "08:40". Null when it isn't one. */
export function timeWords(row: LogRow, program: WordsProgram): { day: string; time: string } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(row.time);
  if (m === null) return null;
  const day = formatDateFor(program, { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) });
  return { day, time: `${m[4]}:${m[5]}` };
}

/** When a row was logged, "15.11.2026 at 08:40", or its Time as it is when it isn't one. */
export function when(row: LogRow, program: WordsProgram): string {
  const at = timeWords(row, program);
  return at === null ? row.time : `${at.day} at ${at.time}`;
}

const BY_HAND: Record<Extract<KeptReason, { kind: "changed by hand" }>["target"], string> = {
  cell: "Changed by hand in the sheet since the run",
  file: "Moved or renamed in Drive since the run",
  message: "Its email labels changed in Gmail since the run",
  property: "Its file details changed in Drive since the run",
};

/** A tab of the tool spreadsheet, where the admin seldom is: it says so, or they would look in the finance sheet. */
const toolTab = (tab: string): string => `the tool spreadsheet's ${tab} tab`;
const unsure = (tab: string): string => `Can't be sure which row of ${toolTab(tab)} this was`;
const NOT_NAMED: Record<Extract<KeptReason, { kind: "row not named" }>["why"], (tab: string) => string> = {
  "not in the log": (tab) => `${unsure(tab)}: The log doesn't name it, and the tab may have been sorted since`,
  gone: (tab) => `Can't find the row in ${toolTab(tab)}: It was changed or removed since`,
  "more than one": (tab) => `${unsure(tab)}: More than one shows the same name`,
  "name moved": (tab) => `${unsure(tab)}: A later change may have changed which row has its name`,
};

/** Why a change is kept, in words. ASCII-only, but for a row's own words: it reaches the log. */
export function keptWords(reason: KeptReason, program: WordsProgram): string {
  switch (reason.kind) {
    case "already undone":
      return `Already undone on ${when(reason.by, program)}`;
    case "an undo":
      return "An undo can't be undone";
    case "changed by a later change": {
      const who = reason.by === "run" ? "a later run" : "the admin";
      return `Changed by ${who} on ${when(reason.row, program)}: ${shownWhy(reason.row.why)}`;
    }
    case "changed by hand":
      return BY_HAND[reason.target];
    case "words by the chip":
      return `${reason.column} shows more than the file's name, or a name the file had before: Look at the cell`;
    case "masked":
      return "The log keeps this value masked, so it can't be put back";
    case "not recorded":
      return "The cell held a link the log can't record, so it can't be put back";
    case "label unknown":
      return `Can't tell which email label this was: ${reason.name}`;
    case "row not found":
      return "Can't find the row: It moved or was removed";
    case "year finished":
      return reason.month === null
        ? `${reason.year} is finished, so this can't be undone`
        : `${reason.month} is finished: Open it for changes, then undo this change on the Runs page`;
    case "month opened":
      return "It opened or closed a month for changes: Use the button on that month's page instead";
    case "row not certain":
      return "Can't tell which row this was: Its date, vendor and amount don't name just one";
    case "row unclear":
      return "Can't tell which row this was: Two differ only in a number the log leaves out";
    case "rows alike":
      return "Can't tell which row this was, since another has or had the same date, vendor and amount: Ask support to correct it";
    case "row not named":
      return NOT_NAMED[reason.why](scrubBankIds(reason.tab));
    case "same row twice": {
      const tab = scrubBankIds(reason.tab);
      const where = reason.where === "Tool spreadsheet" ? toolTab(tab) : `the ${tab} tab`;
      return `Can't tell two of its rows in ${where} apart: Both lead to the same row now`;
    }
    case "lines below": {
      const tab = `the ${scrubBankIds(reason.tab)} tab`;
      const last = rowWords(reason.last, reason.tab, program);
      return last
        ? `Later lines of ${tab} count from this one: Undo the last one first, ${scrubBankIds(last)}, or ask support to clear it`
        : `Something stands below this line of ${tab}, and later lines count from this one: Ask support to clear it`;
    }
    case "line unsure": {
      const tab = `the ${scrubBankIds(reason.tab)} tab`;
      return reason.since === "added"
        ? `The app stopped before it knew whether this line went on ${tab}: Ask support to look at it, and to clear it if it's there twice`
        : `An undo stopped before it knew whether this line was cleared from ${tab}: Ask support to look at it, and to clear it if it shouldn't be there`;
    }
    case "changed since":
      return "Changed since the run, by hand or by another change";
    case "column not found":
      return `Can't find the ${reason.column} column: ${reason.moved ?? "It was renamed, moved or removed"}`;
    case "labels on the test copy":
      return "Email labels are kept on the test copy: Gmail has no test copy";
    case "tab made":
      return "Made a tab and set it up: Undo leaves tabs as they are";
    case "imported rows":
      return "Imported rows: Undo the import on its own";
    case "inbox upload":
      return "A document in the inbox stays there: Set it aside in the inbox";
    case "upload elsewhere":
      return "Undo doesn't know the folder this was added to, so it stays there";
    case "folder gone":
      return "The folder its file came from is gone, or in the trash";
    case "two Duplicates folders":
      return "The year has two Duplicates folders, so its file can't go to either: Ask support to join them";
    case "file in use": {
      const line = rowWords(reason.line.rowIs, reason.line.tab, program);
      return `This file is the receipt on ${line === null ? "another line" : scrubBankIds(line)}: Call support`;
    }
    case "file maybe in use":
      return "Another row's receipt may still point at this file: Can't find that row to check";
    case "move of a filing":
      return `The receipt is still on its line, so undo its filing instead: ${changeWords(reason.filing, program)}`;
    case "unreadable":
      return "The log can't be read back for this change, so it can't be undone";
    case "part of a kept change":
      return partOf(reason.first, program);
    case "no handler":
      return "This kind of change can't be undone yet";
  }
}

/** What an undo's steps do, in words, each effect once: "Clears Receipt, moves Example Shop.pdf back". */
export function effectWords(steps: readonly UndoStep[]): string {
  const effects = [...new Set(steps.map(effectOf))].join(", ");
  return effects.charAt(0).toUpperCase() + effects.slice(1);
}

/** The heading over the scans that an undo leaves in the month's folder. */
export const LEFT_IN_MONTH = "Still in the month's folder";

/**
 * Which scans an undone filing leaves in the month's folder, and how to move them back: by undoing the later change that
 * put them there, which Run History lists under `entry`. That can be done only once the filing is undone, so the preview
 * (`before`) says so.
 */
export function leftWords(
  { names, movedBy, folder, from, canMoveBack }: LeftInMonth,
  entry: { kind: "run" | "change"; when: string },
  before: boolean,
  program: WordsProgram,
): { what: string; how: string } {
  const it = names.length === 1 ? "it" : "them";
  const listedIn = entry.kind === "run" ? `from the run of ${entry.when}` : `of ${entry.when}`;
  const move =
    `o move ${it} back to ${folderName(from)}, go to Run History on the Runs page ` +
    `and undo this change ${listedIn}: ${changeWords(movedBy, program)}.`;
  const how = before ? `Undo this first. Then, t${move}` : `T${move}`;
  return {
    what: scrubBankIds(`${listed(names)}, in ${folderName(folder)}`),
    how: scrubBankIds(canMoveBack ? how : `The app can't move ${it} back. Call support.`),
  };
}

/** The cells that say how an item ended. No screen shows these columns, so words about one are about the item. */
const ENDS_AN_ITEM: readonly string[] = ["Resolved", "Resolved by", "How", "Change", "Dismissed because"];

export function endsAnItem({ tab, column }: { tab: string; column: string }): boolean {
  return tab === ITEMS_TAB && ENDS_AN_ITEM.includes(column);
}

function effectOf(step: UndoStep): string {
  switch (step.kind) {
    case "cell":
      if (endsAnItem(step)) return step.value.kind === "clear" ? "reopens what it closed" : "closes it again";
      return step.value.kind === "clear" ? `clears ${step.column}` : `puts back ${step.column}`;
    case "move file":
      return `moves ${step.name} back`;
    case "file stays":
      return `leaves ${step.name} in ${folderName(step.folder)}, where it is already`;
    case "item stays open":
      return "leaves its needs-attention item open";
    case "file to duplicates":
      return `moves ${step.name} to Duplicates`;
    case "labels":
      return "puts back the email's labels";
    case "file properties":
      return "puts back the file's details";
  }
}
