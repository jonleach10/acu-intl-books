// The checks on a change: each added line, each new or renamed path, and each scan or table file. Pure: the caller
// hands in git's output. Deleted lines and deleted files are never checked, so removing a leak is always allowed.

import { type Finding, type FindingKind, termKinds } from "./findings";
import type { TermIndex } from "./lists";
import { credentialsIn, shapesIn } from "./shapes";

/**
 * The git diff the parser reads: added lines only, no context, plain paths, renames as delete and add. Every file
 * as text, so a binary file, or one a `.gitattributes` marks `-diff`, still shows its lines.
 */
export const DIFF_ARGS = [
  "-c",
  "core.quotePath=false",
  "diff",
  "--no-color",
  "--no-ext-diff",
  "--text",
  "--no-renames",
  "--unified=0",
  "--src-prefix=a/",
  "--dst-prefix=b/",
] as const;

export interface AddedLine {
  path: string;
  line: number;
  text: string;
}

/** Scan, photo and table files: where a receipt or a bank export would land. */
const FILE_TYPES = /\.(?:pdf|jpe?g|png|heic|heif|tiff?|webp|gif|csv|tsv|xlsx?|ods|numbers)$/i;

export interface Allow {
  /** Paths, or folders ending in "/", where a scan or table file may be. */
  files: readonly string[];
  /** Paths, or folders ending in "/", whose lines skip the shape rules, such as the scrubbers' own tests. The list terms and the credentials' shapes still apply. */
  shapeFiles: readonly string[];
}

/** Every added line in a `git diff --unified=0` output, with its path and its line number in the new file. */
export function addedLines(unified: string): AddedLine[] {
  const added: AddedLine[] = [];
  let path: string | null = null;
  /** In a file's header, between `diff --git` and its first hunk: an added line can start with "+++" too. */
  let header = false;
  let next = 0;
  for (const raw of unified.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      path = null;
      header = true;
    } else if (raw.startsWith("@@ ")) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (!hunk) throw new Error("git diff printed a hunk header the guard can't read.");
      next = Number(hunk[1]);
      header = false;
    } else if (header) {
      if (raw.startsWith("+++ ")) {
        // git ends a path that holds a space with a tab, for patch's sake.
        const target = raw.slice(4).replace(/\t$/, "");
        path = target === "/dev/null" ? null : unquote(target).replace(/^b\//, "");
      }
    } else if (raw.startsWith("+") && path !== null) {
      added.push({ path, line: next++, text: raw.slice(1) });
    } else if (raw === "" || raw.startsWith(" ")) {
      // An unchanged line: git's own settings can print them (diff.interHunkContext, GIT_DIFF_OPTS), and they count.
      next++;
    }
  }
  return added;
}

/**
 * Every path in `git diff --name-status -z` output: both paths of a rename or a copy, should git still report one.
 * Throws on output it can't read, so no path is dropped.
 */
function changedPaths(nameStatusZ: string): string[] {
  const parts = nameStatusZ.split("\0");
  if (parts.at(-1) === "") parts.pop();
  const paths: string[] = [];
  for (let i = 0; i < parts.length;) {
    const status = parts[i++]!;
    const count = /^[RC]/.test(status) ? 2 : 1;
    if (!/^[ACDMRTUXB]\d*$/.test(status) || i + count > parts.length)
      throw new Error(`git diff printed a status it can't read: ${JSON.stringify(status)}`);
    paths.push(...parts.slice(i, i + count));
    i += count;
  }
  return [...new Set(paths)];
}

/** The paths a change adds or changes, from `git diff --name-status -z --no-renames`: a deleted path is left out. */
export function keptPaths(nameStatusZ: string): string[] {
  const parts = nameStatusZ.split("\0");
  const deleted = new Set<string>();
  for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i] === "D") deleted.add(parts[i + 1]!);
  return changedPaths(nameStatusZ).filter((p) => !deleted.has(p));
}

/** Every finding in a change. Each kind once per line; each path's own name checked once. */
export function diffFindings(
  change: { unified: string; nameStatusZ: string },
  index: TermIndex | null,
  allow: Allow,
): Finding[] {
  const findings: Finding[] = [];
  for (const path of keptPaths(change.nameStatusZ)) {
    for (const kind of lineKinds(path, index, true)) findings.push({ kind, path });
    if (FILE_TYPES.test(path) && !listed(path, allow.files)) findings.push({ kind: "file-type", path });
  }
  for (const { path, line, text } of addedLines(change.unified)) {
    for (const kind of lineKinds(text, index, !listed(path, allow.shapeFiles))) findings.push({ kind, path, line });
  }
  return findings;
}

/**
 * A line of code or a path: the shapes but not digit runs, which code holds often, and the list terms. Without
 * `shapes` (an allowed file), the credentials' shapes are still checked.
 */
export function lineKinds(text: string, index: TermIndex | null, shapes: boolean): FindingKind[] {
  return [...(shapes ? shapesIn(text, { digits: false }) : credentialsIn(text)), ...termKinds(text, index)];
}

/** Whether a path is on an allow list of paths and folders ending in "/". */
export function listed(path: string, list: readonly string[]): boolean {
  return list.some((a) => (a.endsWith("/") ? path.startsWith(a) : path === a));
}

/** A path as git prints it: C-quoted when it holds a quote, a backslash or a control character. */
function unquote(text: string): string {
  if (!text.startsWith('"')) return text;
  const bytes: number[] = [];
  const body = text.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch !== "\\") {
      bytes.push(...Buffer.from(ch));
      continue;
    }
    const next = body[++i]!;
    const octal = /^[0-7]{3}/.exec(body.slice(i));
    if (octal) {
      bytes.push(parseInt(octal[0], 8));
      i += 2;
    } else {
      const escapes: Record<string, string> = {
        n: "\n",
        t: "\t",
        '"': '"',
        "\\": "\\",
        a: "\x07",
        b: "\b",
        f: "\f",
        r: "\r",
        v: "\v",
      };
      bytes.push(...Buffer.from(escapes[next] ?? next));
    }
  }
  return Buffer.from(bytes).toString("utf8");
}
