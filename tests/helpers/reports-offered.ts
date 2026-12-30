/** What this needs of the browser's document: the helpers are checked without its types. */
interface Page {
  querySelectorAll(selector: string): Iterable<{ getAttribute(name: string): string | null }>;
}

/** The addresses of each Report a Problem on the page that opens on a problem: not the sidebar's. */
export function reportsOffered(): string[] {
  const { document } = globalThis as unknown as { document: Page };
  return [...document.querySelectorAll('a[href*="?problem="]')].map((link) => link.getAttribute("href")!);
}
