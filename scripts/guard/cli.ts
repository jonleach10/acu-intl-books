// npm run guard -- <command>: the real-data checks on text, the staged change, a range of commits or the whole
// tree. Output names a kind and a place, never a value. Exit 0 when clean, 1 on a finding, 2 when the lists
// can't be read (the check fails closed) or the command is wrong.

import { parseAliasTable, resolveAlias } from "../../src/tools/import-bank-statement/aliases";
import { detectFormat } from "../../src/tools/import-bank-statement/bank-format";
import { type Allow, diffFindings, DIFF_ARGS, lineKinds, listed } from "./diff";
import { type Finding, formatFinding, textFindings } from "./findings";
import { keptMessage, PUSH_BASE } from "./hooks";
import { type ListSources, type Loaded, listsFrom, TERM_KINDS, type TermIndex, type TermKind, termHash } from "./lists";
import { sentFindings, sentTexts } from "./objects";
import type { Git } from "./remote";

export interface GuardPorts {
  git: Git;
  /** A file's text, or null when it can't be read. */
  readText(path: string): Promise<string | null>;
  /** A folder's entry names, or null when it can't be read. */
  readDir(path: string): Promise<string[] | null>;
  writeText(path: string, text: string): Promise<void>;
}

export interface GuardPaths {
  /** The checkout that holds the program's config.json, config/ and downloads/. */
  realData: string;
  /** The folder of the bank's CSV exports. */
  bankExports: string;
  /** Support's control folder, where the optional names file is. */
  control: string;
  /** The allow list, docs/guards/real-data-allow.json, from the guard's own checkout. */
  allow: string;
}

export interface CliResult {
  output: string;
  exitCode: number;
}

export interface AllowFile extends Allow {
  /** termHash of each allowed list term: the list names no value. */
  termHashes: readonly string[];
}

const USAGE = [
  "Usage: npm run guard -- <command> [--shapes-only]",
  "  text <file>             check a message or a post's text",
  "  message <file>          check a commit message file as git will keep it, less git's own comment lines",
  "  staged                  check the staged change",
  "  range <base> <head> [<known>]",
  "                          check each commit from base to head on its own, and its message; with known, leave",
  "                          out the commits it holds; a merge is read for what none of its parents holds",
  "  all <head> [<known>...] check every commit head holds, each as range does, less those any known holds",
  "  object <id>             check an annotated tag's message, or a file object's text",
  "  lists                   count the real-data lists' terms, by kind",
  "  baseline                check every tracked file, then count the distinct list terms found, by kind",
  "  allow-found <kind>...   allow every list term of these kinds that the tracked files hold (support's call)",
  "--shapes-only skips the lists, for where there is no real data, such as CI.",
  "baseline --show-terms also prints each list term found and where: real values, for support's own terminal only.",
].join("\n");

const FLAGS = ["--shapes-only", "--show-terms"];

/** origin's main as this repo last fetched it, named in full: a branch or a tag called origin/main can't stand in. */
const named = (rev: string): string => (rev === PUSH_BASE ? "refs/remotes/origin/main" : rev);

export async function main(argv: readonly string[], ports: GuardPorts, paths: GuardPaths): Promise<CliResult> {
  const shapesOnly = argv.includes("--shapes-only");
  const showTerms = argv.includes("--show-terms");
  const [command, ...args] = argv.filter((a) => !FLAGS.includes(a));

  const allow = await readAllow(ports, paths.allow);
  if (typeof allow === "string") return { output: `${allow}\n`, exitCode: 2 };

  const loadIndex = async (): Promise<{ index: TermIndex | null } | CliResult> => {
    if (shapesOnly) return { index: null };
    const loaded = await loadLists(ports, paths, allow.termHashes);
    if (loaded.index === null)
      return {
        output: `The real-data lists can't be read, so nothing passes: ${loaded.problems.join(" ")}\n`,
        exitCode: 2,
      };
    return { index: loaded.index };
  };

  switch (command) {
    case "lists": {
      const loaded = await loadLists(ports, paths, allow.termHashes);
      const lines = TERM_KINDS.map((k) => `${k}: ${loaded.counts[k]}`);
      lines.push(`dropped as too short: ${loaded.dropped.short}`, `dropped as allowed: ${loaded.dropped.allowed}`);
      if (loaded.problems.length > 0) lines.push(`Problems: ${loaded.problems.join(" ")}`);
      return { output: `${lines.join("\n")}\n`, exitCode: loaded.index === null ? 2 : 0 };
    }
    case "text":
    case "message": {
      if (args.length !== 1) return usage();
      const text = await ports.readText(args[0]!);
      if (text === null) return { output: `Can't read ${args[0]}.\n`, exitCode: 2 };
      const lists = await loadIndex();
      if (!("index" in lists)) return lists;
      return report(textFindings(command === "message" ? keptMessage(text) : text, lists.index));
    }
    case "staged": {
      if (args.length !== 0) return usage();
      const lists = await loadIndex();
      if (!("index" in lists)) return lists;
      const change = {
        unified: await ports.git([...DIFF_ARGS, "--cached"]),
        nameStatusZ: await ports.git(["diff", "--cached", "--name-status", "-z", "--no-renames"]),
      };
      return report(diffFindings(change, lists.index, allow));
    }
    case "range": {
      if (args.length !== 2 && args.length !== 3) return usage();
      const [base, head, known] = args.map(named) as [string, string, string?];
      const lists = await loadIndex();
      if (!("index" in lists)) return lists;
      const commits = [`${base}..${head}`, ...(known === undefined ? [] : [`^${known}`])];
      return report(await rangeFindings(ports, commits, lists.index, allow));
    }
    case "all": {
      if (args.length === 0) return usage();
      const [head, ...known] = args.map(named) as [string, ...string[]];
      const lists = await loadIndex();
      if (!("index" in lists)) return lists;
      return report(await rangeFindings(ports, [head, ...known.map((k) => `^${k}`)], lists.index, allow));
    }
    case "object": {
      if (args.length !== 1) return usage();
      const { texts, problem } = await sentTexts(ports.git, args[0]!);
      if (problem !== undefined)
        return { output: `The guard can't read what this ref is on, so nothing passes: ${problem}.\n`, exitCode: 2 };
      if (texts.length === 0) return { output: "A commit: range and all check it.\n", exitCode: 0 };
      const lists = await loadIndex();
      if (!("index" in lists)) return lists;
      return report(sentFindings(texts, lists.index));
    }
    case "baseline": {
      if (args.length !== 0 || (showTerms && shapesOnly)) return usage();
      const lists = await loadIndex();
      if (!("index" in lists)) return lists;
      const { findings, terms } = await baselineFindings(ports, lists.index, allow);
      const result = report(findings);
      const summary = termSummary(terms, lists.index, showTerms);
      return { ...result, output: `${result.output}${summary}` };
    }
    case "allow-found": {
      const kinds = args as TermKind[];
      if (kinds.length === 0 || shapesOnly || !kinds.every((k) => (TERM_KINDS as readonly string[]).includes(k)))
        return usage();
      const lists = await loadIndex();
      if (!("index" in lists) || lists.index === null) return "index" in lists ? usage() : lists;
      const index = lists.index;
      const { terms } = await baselineFindings(ports, index, allow);
      const added = [...terms].filter(([, hit]) => kinds.includes(hit.kind)).map(([id]) => termHash(index.termOf(id)!));
      const termHashes = [...new Set([...allow.termHashes, ...added])].sort();
      const file = { termHashes, files: allow.files, shapeFiles: allow.shapeFiles };
      await ports.writeText(paths.allow, `${JSON.stringify(file, null, 2)}\n`);
      return { output: `Allowed ${added.length} terms of ${kinds.join(", ")}. Values aren't shown.\n`, exitCode: 0 };
    }
    default:
      return usage();
  }
}

function usage(): CliResult {
  return { output: `${USAGE}\n`, exitCode: 2 };
}

function report(findings: readonly Finding[]): CliResult {
  if (findings.length === 0) return { output: "Clean: no real data's shapes or list terms found.\n", exitCode: 0 };
  return {
    output: `${findings.map(formatFinding).join("\n")}\n${findings.length} found. Nothing above shows a value.\n`,
    exitCode: 1,
  };
}

const SHA = /^[0-9a-f]{40,64}$/;

/**
 * Each commit git log lists for `commits` on its own, oldest first: the lines and paths it adds against its first
 * parent (a root commit's against the empty tree), then its message. So a shape one commit adds and a later one takes
 * out is still found, which the net change of the range never shows. Each finding names its commit. Throws on a log it
 * can't read.
 *
 * A merge is read for what none of its parents holds: a finding stands only when each parent lacks that line or path.
 * Nothing gets by that way. A parent that holds it is either left out of the list, and then the repo pushed to has it
 * already, since `commits` leaves out only what that repo holds; or it's in the list and read itself. There the line is
 * found, or one of its own parents holds it, and the same goes for that one. History ends, so the line is found in some
 * commit of the list or is there already, in that same file.
 */
async function rangeFindings(
  ports: GuardPorts,
  commits: readonly string[],
  index: TermIndex | null,
  allow: Allow,
): Promise<Finding[]> {
  const log = await ports.git(["log", "--reverse", "--format=%H%x00%P%x00%B%x00", ...commits]);
  const parts = log.split("\0");
  if (parts.length % 3 !== 1 || parts[parts.length - 1]!.trim() !== "")
    throw new Error("git log printed a commit list the guard can't read.");
  const against = async (parent: string, sha: string) =>
    diffFindings(
      {
        unified: await ports.git([...DIFF_ARGS, parent, sha]),
        nameStatusZ: await ports.git(["diff", "--name-status", "-z", "--no-renames", parent, sha]),
      },
      index,
      allow,
    );
  const findings: Finding[] = [];
  let emptyTree: string | null = null;
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const sha = parts[i]!.trim();
    const parents = parts[i + 1]!.split(" ").filter(Boolean);
    if (!SHA.test(sha) || !parents.every((p) => SHA.test(p)))
      throw new Error("git log printed a commit list the guard can't read.");
    if (parents.length === 0) emptyTree ??= (await ports.git(["hash-object", "-t", "tree", "/dev/null"])).trim();
    const [first = emptyTree!, ...others] = parents;
    let found = await against(first, sha);
    for (const parent of others) {
      if (found.length === 0) break;
      const lacks = new Set((await against(parent, sha)).map(placeOf));
      found = found.filter((f) => lacks.has(placeOf(f)));
    }
    const where = `commit ${sha.slice(0, 12)}`;
    for (const f of found) findings.push({ ...f, path: `${where} ${f.path}` });
    for (const f of textFindings(parts[i + 2]!, index)) findings.push({ ...f, path: `${where} message` });
  }
  return findings;
}

/** A finding's kind and place in the commit: the same for the same line whichever parent the commit is read against. */
const placeOf = (f: Finding): string => JSON.stringify([f.kind, f.path, f.line]);

/** Where each list term was found: its id, its kind, and the places. */
type TermHits = Map<number, { kind: TermKind; places: string[] }>;

/** Every tracked file as the working tree holds it, each line read as though it were added. Binary files: name only. */
async function baselineFindings(
  ports: GuardPorts,
  index: TermIndex | null,
  allow: Allow,
): Promise<{ findings: Finding[]; terms: TermHits }> {
  const files = (await ports.git(["ls-files", "-z"])).split("\0").filter(Boolean);
  const findings: Finding[] = [];
  const terms: TermHits = new Map();
  for (const path of files) {
    findings.push(...diffFindings({ unified: "", nameStatusZ: `A\0${path}\0` }, index, allow));
    const text = await ports.readText(path);
    if (text === null || text.slice(0, 8000).includes("\0")) continue;
    const shapes = !listed(path, allow.shapeFiles);
    text.split("\n").forEach((lineText, i) => {
      for (const kind of lineKinds(lineText, index, shapes)) findings.push({ kind, path, line: i + 1 });
      for (const { id, kind } of index?.matchesIn(lineText) ?? []) {
        const hit = terms.get(id) ?? { kind, places: [] };
        hit.places.push(`${path}:${i + 1}`);
        terms.set(id, hit);
      }
    });
  }
  return { findings, terms };
}

/** How many distinct list terms the tree holds, by kind; with showTerms, each term and where. */
function termSummary(terms: TermHits, index: TermIndex | null, showTerms: boolean): string {
  if (index === null) return "";
  const lines = ["Distinct list terms found, by kind:"];
  for (const kind of TERM_KINDS) {
    const hits = [...terms.values()].filter((t) => t.kind === kind);
    if (hits.length > 0)
      lines.push(`  ${kind}: ${hits.length} terms, ${hits.reduce((n, t) => n + t.places.length, 0)} lines`);
  }
  if (showTerms) {
    lines.push("", "Each term (real values: keep them in this terminal):");
    for (const [id, { kind, places }] of terms) {
      const files = new Set(places.map((p) => p.replace(/:\d+$/, "")));
      lines.push(
        `  [${kind}] "${index.termOf(id)}": ${places.length} lines in ${files.size} files, first ${places[0]}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

async function readAllow(ports: GuardPorts, path: string): Promise<AllowFile | string> {
  const text = await ports.readText(path);
  if (text === null) return `The allow list ${path} can't be read.`;
  try {
    const value = JSON.parse(text) as Partial<AllowFile>;
    const strings = (v: unknown) => Array.isArray(v) && v.every((s) => typeof s === "string");
    if (!strings(value.termHashes) || !strings(value.files) || !strings(value.shapeFiles)) throw new Error();
    return { termHashes: value.termHashes!, files: value.files!, shapeFiles: value.shapeFiles! };
  } catch {
    return `The allow list ${path} isn't { "termHashes": [...], "files": [...], "shapeFiles": [...] }.`;
  }
}

/** The lists as every check uses them, less the allow list's terms. No index when either can't be read. */
export async function guardLists(
  ports: GuardPorts,
  paths: GuardPaths,
): Promise<{ index: TermIndex | null; problems: string[] }> {
  const allow = await readAllow(ports, paths.allow);
  if (typeof allow === "string") return { index: null, problems: [allow] };
  const loaded = await loadLists(ports, paths, allow.termHashes);
  return { index: loaded.index, problems: loaded.problems };
}

export async function loadLists(ports: GuardPorts, paths: GuardPaths, allowHashes: readonly string[]): Promise<Loaded> {
  const downloads = `${paths.realData}/downloads`;
  const names = await ports.readDir(downloads);
  const manifests: (string | null)[] = [];
  for (const name of names ?? []) {
    // An entry that isn't a folder reads as null and holds no manifest.
    for (const file of (await ports.readDir(`${downloads}/${name}`)) ?? []) {
      if (/^manifest.*\.json$/.test(file)) manifests.push(await ports.readText(`${downloads}/${name}/${file}`));
    }
  }
  const sources: ListSources = {
    config: await ports.readText(`${paths.realData}/config.json`),
    ...(await transfers(ports, paths)),
    manifests,
    downloadNames: names,
    named: await ports.readText(`${paths.control}/real-data-terms.txt`),
  };
  return listsFrom(sources, allowHashes);
}

/**
 * Every transfer's counterparty in the bank exports, and which a vendor alias matches. Null when the exports or
 * the alias file can't be read or parsed: the error's own text isn't passed on, since it may quote a value.
 */
async function transfers(
  ports: GuardPorts,
  paths: GuardPaths,
): Promise<Pick<ListSources, "transferCounterparties" | "isVendor">> {
  const none = { transferCounterparties: null, isVendor: () => false };
  const aliasText = await ports.readText(`${paths.realData}/config/vendor-aliases.json`);
  const files = (await ports.readDir(paths.bankExports))?.filter((f) => f.toLowerCase().endsWith(".csv"));
  if (aliasText === null || files === undefined || files.length === 0) return none;
  try {
    const table = parseAliasTable(JSON.parse(aliasText));
    const counterparties: string[] = [];
    for (const file of files) {
      const text = await ports.readText(`${paths.bankExports}/${file}`);
      if (text === null) return none;
      for (const row of detectFormat(text).parse(text).booked)
        if (row.kind === "transfer") counterparties.push(row.counterparty);
    }
    return { transferCounterparties: counterparties, isVendor: (c) => resolveAlias(table, c) !== null };
  } catch {
    return none;
  }
}
