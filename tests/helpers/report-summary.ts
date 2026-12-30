// Reading a run's report: its `## Summary` table, and which of its rows are only counts, with no name or file name. Pure.

export interface SummaryRow {
  label: string;
  /** The value cells, after the label cell. */
  values: string[];
}

export interface SummaryTable {
  rows: SummaryRow[];
}

export interface Counts {
  rows: SummaryRow[];
  /** How many Summary rows were left out: a value cell that is not a number or money, or a label with a long digit run. */
  leftOut: number;
}

const COUNT = /^-?\d+(?:\.\d+)?$/;
const MONEY = /^-?€\d{1,3}(?:,?\d{3})*\.\d{2}$/;
/** A run of five or more digits in a label could be an account, a card or an order number. */
const LONG_DIGITS = /\d{5,}/;

/** The table right under the report's `## Summary` heading, or null when there is none. */
export function parseSummary(markdown: string): SummaryTable | null {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === "## Summary");
  if (start < 0) return null;
  let i = start + 1;
  while (i < lines.length && lines[i]!.trim() === "") i++;
  const table: string[] = [];
  for (; i < lines.length && lines[i]!.trim().startsWith("|"); i++) table.push(lines[i]!.trim());
  if (table.length < 2 || !/^\|\s*:?-{3,}/.test(table[1]!)) return null;

  const seen = new Map<string, number>();
  const rows = table.slice(2).map((line) => {
    const [label = "", ...values] = cells(line);
    const n = (seen.get(label) ?? 0) + 1;
    seen.set(label, n);
    return { label: n === 1 ? label : `${label} (${n})`, values };
  });
  return { rows };
}

/** Only the rows whose every value cell is a number or money; the rest are counted, not kept. */
export function countsOnly(table: SummaryTable): Counts {
  const rows = table.rows.filter(
    ({ label, values }) =>
      values.length > 0 && values.every((v) => COUNT.test(v) || MONEY.test(v)) && !LONG_DIGITS.test(label),
  );
  return { rows, leftOut: table.rows.length - rows.length };
}

/** The cells of a Markdown table row, with MarkdownReport's `\|` escape undone. */
function cells(line: string): string[] {
  const inner = line.replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return inner.split(/(?<!\\)\|/).map((c) => c.trim().replaceAll("\\|", "|"));
}
