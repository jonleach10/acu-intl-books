// Counts the references to tickets, plan questions and sections in the comments under src/: `#` and digits,
// `Q` and digits, `§` and a digit. A reader can't follow one: git holds the history and the plans live outside
// the repo. The ratchet test (tests/comment-references.test.ts) holds the count at or below its baseline.
// Reads source; runs nothing.
//
// Run as a script, it writes today's count to the baseline, and only if the total doesn't rise:
//   node --import tsx tests/helpers/comment-references.ts

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { REPO_ROOT } from "./source-imports";

/** The baseline, beside the ratchet test. */
export const BASELINE = join(REPO_ROOT, "tests", "comment-references-baseline.json");

/** The references in comments: in total, and per file (paths from the repo's root) for each file above 0. */
export interface ReferenceCounts {
  total: number;
  files: Record<string, number>;
}

/** The files read: those with `//` or `/* *\/` comments. Fonts, images, HTML and JSON have none. */
const SOURCE = /\.(tsx?|css)$/;

/** The references in the comments of every source file under `dir`. */
export function measure(dir = "src", root: string = REPO_ROOT): ReferenceCounts {
  const files: Record<string, number> = {};
  const paths = readdirSync(join(root, dir), { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && SOURCE.test(e.name))
    .map((e) => relative(root, join(e.parentPath, e.name)).split(sep).join("/"))
    .sort();
  for (const path of paths) {
    const count = countReferences(readFileSync(join(root, path), "utf8"), path);
    if (count > 0) files[path] = count;
  }
  return { total: sum(files), files };
}

export function readBaseline(path: string): ReferenceCounts {
  return JSON.parse(readFileSync(path, "utf8")) as ReferenceCounts;
}

/**
 * Null when the measured total is at or below the baseline's. Otherwise the failure: both totals, each file whose
 * count is above its baseline entry (a file the baseline doesn't name counts from 0), and what to do instead.
 */
export function ratchet(measured: ReferenceCounts, baseline: ReferenceCounts): string | null {
  if (measured.total <= baseline.total) return null;
  const rose = Object.entries(measured.files)
    .filter(([path, count]) => count > (baseline.files[path] ?? 0))
    .map(([path, count]) => `  ${path}: ${baseline.files[path] ?? 0} → ${count}`);
  return [
    `References in comments under src/ rose from ${baseline.total} to ${measured.total}. Files that went up:`,
    ...rose,
    "Put the ticket, plan, question or review reference in the commit message, " +
      "or state the fact the code can't show without it.",
  ].join("\n");
}

/**
 * Writes the counts as the baseline: files above 0 only, keys sorted, their sum as the total. When a baseline is
 * there already and the new total is above its total, it writes nothing: raising the number is a hand edit.
 */
export function writeBaseline(path: string, counts: ReferenceCounts): { written: boolean; message: string } {
  const files = Object.fromEntries(
    Object.entries(counts.files)
      .filter(([, count]) => count > 0)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  const total = sum(files);
  if (existsSync(path)) {
    const before = readBaseline(path).total;
    if (total > before) {
      return { written: false, message: `Not written: the total would rise from ${before} to ${total}.` };
    }
  }
  writeFileSync(path, `${JSON.stringify({ total, files }, null, 2)}\n`);
  return { written: true, message: `Baseline written: ${total} references in ${Object.keys(files).length} files.` };
}

function sum(files: Record<string, number>): number {
  return Object.values(files).reduce((a, b) => a + b, 0);
}

/**
 * `#12` and `#65a`, but not a colour such as `#fff` or `#1a2b3c`; `Q7` but not `FAQ1`; `§6` but not `§ 6`. A digit
 * run and one lower-case letter is a ticket: a three-digit colour such as `#12a` reads as one too.
 */
const REFERENCE = /#\d+[a-z]?(?!\w)|\bQ\d+\b|§\d/g;

/** How many references one comment's text holds. */
export function referencesIn(comment: string): number {
  return comment.match(REFERENCE)?.length ?? 0;
}

/** The text of every `//` and `/* *\/` comment in a source file, read by its extension: .ts, .tsx or .css. */
export function commentsOf(source: string, path: string): string[] {
  return path.endsWith(".css") ? cssComments(source) : scriptComments(source, path.endsWith(".tsx"));
}

/**
 * The references in a file's comments. A file whose text holds none anywhere has none in its comments, so it isn't
 * parsed: that is nearly every file.
 */
export function countReferences(source: string, path: string): number {
  if (source.search(REFERENCE) < 0) return 0;
  return commentsOf(source, path).reduce((sum, comment) => sum + referencesIn(comment), 0);
}

/**
 * Comments only sit in the trivia between two tokens, so the parser's tokens, in order, give every place to look:
 * the file's start and each token's end. Strings, template literals and regexes are whole tokens, so nothing in
 * them is read. JSX text is a token too, but the text after it isn't trivia, so the place before it is skipped.
 * Doc comments are nodes of their own in the tree; they're skipped as nodes and read as trivia like the rest.
 */
function scriptComments(source: string, tsx: boolean): string[] {
  const file = ts.createSourceFile(
    "x",
    source,
    ts.ScriptTarget.Latest,
    false,
    tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const tokens: ts.Node[] = [];
  const walk = (node: ts.Node): void => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(file);
    if (children.length === 0) tokens.push(node);
    else children.forEach(walk);
  };
  walk(file);
  const places = [0];
  tokens.forEach((token, i) => {
    const next = tokens[i + 1];
    if (token.kind !== ts.SyntaxKind.JsxText && next?.kind !== ts.SyntaxKind.JsxText) places.push(token.end);
  });
  const seen = new Set<number>();
  const comments: string[] = [];
  for (const place of places) {
    // The trailing ranges are those on the token's own line, the leading ones those after it: both are needed.
    const ranges = [
      ...(ts.getTrailingCommentRanges(source, place) ?? []),
      ...(ts.getLeadingCommentRanges(source, place) ?? []),
    ];
    for (const range of ranges) {
      if (seen.has(range.pos)) continue;
      seen.add(range.pos);
      comments.push(source.slice(range.pos, range.end));
    }
  }
  return comments;
}

/** CSS has only `/* *\/` comments. A quoted string is stepped over, so a `/*` in one opens nothing. */
function cssComments(source: string): string[] {
  const comments: string[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i]!;
    if (c === '"' || c === "'") {
      i++;
      while (i < source.length && source[i] !== c && source[i] !== "\n") i += source[i] === "\\" ? 2 : 1;
      i++;
    } else if (c === "/" && source[i + 1] === "*") {
      const close = source.indexOf("*/", i + 2);
      const end = close < 0 ? source.length : close + 2;
      comments.push(source.slice(i, end));
      i = end;
    } else {
      i++;
    }
  }
  return comments;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { written, message } = writeBaseline(BASELINE, measure());
  console.log(message);
  if (!written) process.exitCode = 1;
}
