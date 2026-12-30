// The architecture page's numbers (`npm run arch:report`): how src/ is layered today, as paths and counts only.
// It counts imports with the same helper as tests/import-boundaries.test.ts, so the page and the test can't
// disagree. Reads source and docs/architecture.md; runs nothing.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  crossesBoundary,
  fileEdges,
  folderCycles,
  folderOf,
  layerOf,
  sourceFiles,
  type FileEdge,
} from "../../tests/helpers/source-imports";

export interface FolderEdge {
  from: string;
  to: string;
  imports: number;
  typeOnly: number;
  /** True when the edge breaks the layer rules (points up, tool to tool, or the app into a tool). */
  boundary: boolean;
}

export interface PathCount {
  path: string;
  count: number;
}

export interface PathLines {
  path: string;
  lines: number;
}

export interface ArchReport {
  commit: string;
  srcLines: number;
  layers: {
    sharedToTools: { files: number; imports: number; typeOnly: number };
    toolToTool: { folderEdges: number; imports: number };
    appToTools: { files: number; imports: number };
    toolsOrSharedToApp: number;
    domainFiles: number;
  };
  /** One per pair of folders that import each other, sandbox included; the sandbox counts against no target. */
  edges: FolderEdge[];
  /** Folder cycles among the tools, shared and domain. */
  cycles: string[][];
  /** Folder cycles among the tools alone. */
  toolCycles: string[][];
  centsSites: PathCount[];
  entryPoints: PathLines[];
  largestFiles: PathLines[];
  frozenList: { edges: number; withReason: number };
  invariants: { total: number; namingAGuard: number };
  roughEdges: { total: number; withTicket: number };
}

export interface ReportInput {
  root: string;
  commit: string;
  /** tests/import-boundaries-list.ts's ALLOWED_EDGES. */
  allowedEdges: Record<string, string>;
  /** The reason every import already there at the freeze carries; any other reason was added later. */
  frozenReason: string;
}

/**
 * The modules allowed to turn a float into cents and back: the sheet-number helpers. They don't exist yet;
 * the PR that adds them lists them here.
 */
export const CENTS_HELPERS: readonly string[] = [];

/** A multiplication or division by 100. */
const BY_100 = /[*/]\s*100\b|\b100\s*\*/;

/** A money name on the same line. */
const MONEY_NAME = /cents|amount|euro|money|price|fee|numberValue|CURRENCY/i;

/**
 * True for a line that looks like a hand conversion between euros and cents. Rough by design. It catches
 * `Math.round(n * 100)` and `cents / 100` beside a money name, a Sheets `numberValue`, or a CURRENCY format.
 * It also catches string parsers that build cents from digits (`Number(whole) * 100` beside `cents`). It misses
 * a conversion whose line names no money (`Math.round(value * 100)`), one split over lines, and `toFixed(2)`
 * with no `/ 100`. A percentage or a date number (`month * 100`) names no money, so it isn't counted.
 */
export function isCentsSite(line: string): boolean {
  return BY_100.test(line) && MONEY_NAME.test(line);
}

function lineCount(source: string): number {
  if (source === "") return 0;
  return source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
}

/** The body of `## <n>.` in a markdown file, after its heading line, up to the next `## ` heading. */
function section(markdown: string, n: number): string {
  const heading = new RegExp(`^## ${n}\\..*$`, "m").exec(markdown);
  if (!heading) return "";
  const rest = markdown.slice(heading.index + heading[0].length);
  const end = rest.search(/^## /m);
  return end < 0 ? rest : rest.slice(0, end);
}

/** Edges between folders. A file outside src/, such as package.json, is its own folder, and always a boundary. */
function folderEdges(edges: readonly FileEdge[]): FolderEdge[] {
  const byPair = new Map<string, FolderEdge>();
  for (const e of edges) {
    const [from, to] = [folderOf(e.from), folderOf(e.to)];
    if (from === to) continue;
    const key = `${from}\0${to}`;
    const edge = byPair.get(key) ?? { from, to, imports: 0, typeOnly: 0, boundary: crossesBoundary(from, to) };
    edge.imports += e.imports;
    edge.typeOnly += e.typeOnly;
    byPair.set(key, edge);
  }
  return [...byPair.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
}

export function archReport({ root, commit, allowedEdges, frozenReason }: ReportInput): ArchReport {
  const files = sourceFiles("src", root);
  const sources = new Map(files.map((f) => [f, readFileSync(join(root, f), "utf8")]));
  const lines = files.map((path) => ({ path, lines: lineCount(sources.get(path)!) }));

  const { edges } = fileEdges("src", root);
  const between = (from: (f: string) => boolean, to: (f: string) => boolean) =>
    edges.filter((e) => from(folderOf(e.from)) && to(folderOf(e.to)));
  const isTool = (f: string) => layerOf(f) === "tools";
  const sum = (es: FileEdge[], key: "imports" | "typeOnly") => es.reduce((n, e) => n + e[key], 0);
  const distinctFrom = (es: FileEdge[]) => new Set(es.map((e) => e.from)).size;

  const sharedToTools = between((f) => f === "shared", isTool);
  const toolToTool = between(isTool, isTool).filter((e) => folderOf(e.from) !== folderOf(e.to));
  const appToTools = between((f) => layerOf(f) === "app", isTool);
  const intoApp = between(
    (f) => f === "shared" || isTool(f),
    (f) => layerOf(f) === "app",
  );

  const centsSites = files
    .filter((f) => !CENTS_HELPERS.includes(f))
    .map((path) => ({ path, count: sources.get(path)!.split("\n").filter(isCentsSite).length }))
    .filter((s) => s.count > 0);

  const doc = existsSync(join(root, "docs/architecture.md"))
    ? readFileSync(join(root, "docs/architecture.md"), "utf8")
    : "";
  const invariants = section(doc, 6)
    .split("\n")
    .filter((l) => /^\d+\.\s/.test(l));
  const roughEdges = section(doc, 7)
    .split("\n")
    .filter((l) => /^- /.test(l));

  return {
    commit,
    srcLines: lines.reduce((n, f) => n + f.lines, 0),
    layers: {
      sharedToTools: {
        files: distinctFrom(sharedToTools),
        imports: sum(sharedToTools, "imports"),
        typeOnly: sum(sharedToTools, "typeOnly"),
      },
      toolToTool: {
        folderEdges: new Set(toolToTool.map((e) => `${folderOf(e.from)}\0${folderOf(e.to)}`)).size,
        imports: sum(toolToTool, "imports"),
      },
      appToTools: { files: distinctFrom(appToTools), imports: sum(appToTools, "imports") },
      toolsOrSharedToApp: sum(intoApp, "imports"),
      domainFiles: files.filter((f) => f.startsWith("src/domain/")).length,
    },
    edges: folderEdges(edges),
    cycles: folderCycles(edges),
    toolCycles: folderCycles(edges, ["tools"]),
    centsSites,
    entryPoints: lines.filter((f) => /^src\/tools\/[^/]+\/index\.ts$/.test(f.path)),
    largestFiles: [...lines].sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path)).slice(0, 10),
    frozenList: {
      edges: Object.keys(allowedEdges).length,
      withReason: Object.values(allowedEdges).filter((why) => why !== frozenReason).length,
    },
    invariants: {
      total: invariants.length,
      namingAGuard: invariants.filter((l) => /\btests\/[\w./-]+\.test\.tsx?\b/.test(l)).length,
    },
    roughEdges: { total: roughEdges.length, withTicket: roughEdges.filter((l) => /#\d+/.test(l)).length },
  };
}
