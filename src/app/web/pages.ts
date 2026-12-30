// The sidebar's pages as the tests on Node can read them: which page an address opens, where a page's link goes, and
// which clicks change the screen in place. The list itself is in App.tsx, one line a page, with each page's screen.
// Pure. No DOM types here.

/** A page of the app, as the list in App.tsx names it. */
export interface PageEntry {
  /** In the sidebar, and the page's own title. */
  name: string;
  address: string;
  /** Its link goes back to what was open on it, such as the month selected, rather than to the page as it first opens. */
  keepsPlace?: true;
}

/** The page an address path opens: the list's first for one no page has. */
export function pageAt<P extends PageEntry>(pages: readonly P[], path: string): P {
  const address = path.replace(/(?<=.)\/$/, "");
  return pages.find((p) => p.address === address) ?? pages[0]!;
}

/** The address a page's link in the sidebar opens. `left` holds what followed each page's address when it was left. */
export function linkAddress(page: PageEntry, left: Readonly<Record<string, string>>): string {
  return page.address + ((page.keepsPlace && left[page.address]) || "");
}

/** What a click on a link says of itself. */
export interface LinkClick {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/**
 * Whether a click on a page's link changes the screen in place. A plain click to another page does, so the run being
 * followed and its result stay. The rest is the browser's: a new tab, or the open page loaded afresh. `from` and `to`
 * are pages' addresses.
 */
export function staysInApp(click: LinkClick, go: { from: string; to: string }): boolean {
  const plain = click.button === 0 && !click.metaKey && !click.ctrlKey && !click.shiftKey && !click.altKey;
  return plain && go.from !== go.to;
}

/** The Receipts screen's address. Here too, since a link opens it on one receipt. */
export const RECEIPTS_ADDRESS = "/receipts";

/** The address that opens Receipts with this one in front. */
export function receiptAddress(scan: string): string {
  return `${RECEIPTS_ADDRESS}?receipt=${encodeURIComponent(scan)}`;
}

/** The receipt an address asks to have in front; null for none. */
export function receiptAskedFor(search: string): string | null {
  return new URLSearchParams(search).get("receipt") || null;
}

/** Report a Problem's address. Here too, since the stuck panel's link opens it on one problem. */
export const REPORT_ADDRESS = "/report-a-problem";

/** The address that opens Report a Problem on this problem. */
export function reportAddress(problemId: string): string {
  return `${REPORT_ADDRESS}?problem=${encodeURIComponent(problemId)}`;
}

/** The problem an address opens Report a Problem on, or null: then the page takes the latest. */
export function problemIn(search: string): string | null {
  return new URLSearchParams(search).get("problem") || null;
}
