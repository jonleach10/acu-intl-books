// What the guard reports: a kind and a place, never the value or the line's text, so a refusal can be printed,
// logged or posted without carrying what it found.

import type { TermIndex, TermKind } from "./lists";
import { shapesIn, type ShapeKind } from "./shapes";

export type RuleKind = "co-author" | "claude-session" | "generated" | "queue-ref";
export type FindingKind = ShapeKind | `term:${TermKind}` | RuleKind | "file-type";

export interface Finding {
  kind: FindingKind;
  path?: string;
  /** 1-based, in the file or the text. */
  line?: number;
}

/** The house rules for commit messages and PR, issue and comment text. */
const RULES: readonly (readonly [RuleKind, RegExp])[] = [
  ["co-author", /^\s*co-authored-by\s*:/im],
  ["claude-session", /^\s*claude-session\s*:/im],
  ["generated", /generated with \[?claude code/i],
  ["queue-ref", /(?<![\p{L}\p{N}])Q\d{1,4}(?![\p{L}\p{N}])/u],
];

/**
 * Every finding in a message or a post: the shapes, digit runs included; the list terms; the house rules. Each
 * kind is reported once per line. A term that only matches across a line break is reported without a line.
 */
export function textFindings(text: string, index: TermIndex | null): Finding[] {
  const findings: Finding[] = [];
  const seen = new Set<FindingKind>();
  text.split("\n").forEach((lineText, i) => {
    const line = i + 1;
    const kinds: FindingKind[] = [
      ...shapesIn(lineText, { digits: true }),
      ...termKinds(lineText, index),
      ...RULES.filter(([, rule]) => rule.test(lineText)).map(([kind]) => kind),
    ];
    for (const kind of kinds) {
      findings.push({ kind, line });
      seen.add(kind);
    }
  });
  for (const kind of termKinds(text, index)) if (!seen.has(kind)) findings.push({ kind });
  return findings;
}

export function termKinds(text: string, index: TermIndex | null): FindingKind[] {
  return index === null ? [] : index.kindsIn(text).map((k) => `term:${k}` as const);
}

const TERM_LABELS: Record<TermKind, string> = {
  "sheet-id": "a sheet's ID",
  "drive-name": "a Drive or folder name",
  card: "a card's last four",
  "file-id": "a Drive file's ID",
  "message-id": "a Gmail message's ID",
  "order-number": "an Amazon order number",
  payee: "a name from the bank's transfers",
  named: "a person's name from the names file",
};

/** What a kind means and how to fix it. Never the value. */
export function explain(kind: FindingKind): string {
  if (kind.startsWith("term:")) {
    const label = TERM_LABELS[kind.slice(5) as TermKind];
    return `real data from the local lists (${label}). Use a synthetic value instead.`;
  }
  switch (kind as Exclude<FindingKind, `term:${string}`>) {
    case "bank-id":
      return "a bank identifier's shape (an IBAN, a card number or a labelled account number). Use a synthetic one: synthetic IBANs start with DE00.";
    case "digits":
      return "a run of 8 or more digits, as an account or a reference holds. Leave it out, or use a short synthetic number.";
    case "email":
      return "an email address. Use one at example.org.";
    case "google-id":
      return "a Google ID's shape (44 characters). Use a short made-up ID.";
    case "claude-login":
      return "a Claude login token's shape. A login never goes into git; in a test, put a made-up one together at run time.";
    case "github-token":
      return "a GitHub token's shape. A token never goes into git; in a test, put a made-up one together at run time.";
    case "co-author":
      return "a Co-Authored-By line. Commits and PRs carry none.";
    case "claude-session":
      return "a Claude-Session line. Commits and PRs carry none.";
    case "generated":
      return "a 'Generated with Claude Code' line. PRs carry none.";
    case "queue-ref":
      return "a local queue reference (Q and a number). Cite the GitHub issue instead, if anything.";
    case "file-type":
      return "a scan or table file (.pdf, an image, .csv or a spreadsheet). Use a synthetic fixture; support adds its path to docs/guards/real-data-allow.json.";
  }
}

/** One line per finding: where, then what. */
export function formatFinding(f: Finding): string {
  const where =
    f.path === undefined
      ? f.line === undefined
        ? ""
        : `line ${f.line}`
      : f.line === undefined
        ? f.path
        : `${f.path}:${f.line}`;
  return `${where ? `${where}: ` : ""}${explain(f.kind)}`;
}
