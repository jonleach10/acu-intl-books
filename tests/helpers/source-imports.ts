// What each source file imports, read with regexes: the shared helper of the structural tests
// (tests/write-path-structure.test.ts, tests/import-boundaries.test.ts) and of `npm run arch:report`, so the
// tests and the architecture page count the same imports. Reads source; runs nothing.
//
// Not the sandbox's guard: that one (tests/helpers/import-graph.ts) parses with TypeScript and follows names
// through links, and weakening it is door 12.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The repo's root, from this file's place in tests/helpers/. */
export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** Every .ts and .tsx file under `dir`, as a path from `root` with forward slashes. */
export function sourceFiles(dir: string, root: string = REPO_ROOT): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name))
    .map((e) => toPosix(relative(root, join(e.parentPath, e.name))))
    .sort();
}

/**
 * The source with each `//` comment blanked, so a semicolon in one can't end an import's list. A comment starts
 * a line or follows a space, so the `//` of a URL in a string stays. Block comments are left as they are.
 */
function withoutLineComments(source: string): string {
  return source.replace(/(^|\s)\/\/.*$/gm, "$1");
}

/**
 * An import or re-export's clause, up to `from`: no semicolon and no quote, so the word "from" in a string
 * later in the file, such as `Pick<Email, "from">`, isn't read as one.
 */
const CLAUSE = String.raw`[^;"'\x60]*?`;
const VALUE_STATIC = new RegExp(
  String.raw`^\s*(?:import|export)\s+(?!type\b)${CLAUSE}\bfrom\s*["']([^"']+)["']`,
  "gms",
);
const TYPE_STATIC = new RegExp(String.raw`^\s*(?:import|export)\s+type\b${CLAUSE}\bfrom\s*["']([^"']+)["']`, "gms");

/** Every module specifier a file imports or re-exports as a value, dynamic imports included. */
export function valueImports(source: string): string[] {
  const code = withoutLineComments(source);
  const statics = [...code.matchAll(VALUE_STATIC)];
  const dynamics = [...code.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)];
  return [...statics, ...dynamics].map((m) => m[1]!);
}

/** Every module specifier a file imports or re-exports with `import type` or `export type`. */
export function typeImports(source: string): string[] {
  return [...withoutLineComments(source).matchAll(TYPE_STATIC)].map((m) => m[1]!);
}

/** A side-effect import, such as a stylesheet: `import "./x.css";`. */
function sideEffectImports(source: string): string[] {
  return [...source.matchAll(/^\s*import\s*["']([^"']+)["']/gm)].map((m) => m[1]!);
}

export interface SourceImport {
  specifier: string;
  /** True for `import type` and `export type`, which TypeScript erases. An inline `{ type X }` counts as a value. */
  typeOnly: boolean;
}

/** Every import and re-export in a file, one per statement. */
export function importsOf(source: string): SourceImport[] {
  return [
    ...valueImports(source).map((specifier) => ({ specifier, typeOnly: false })),
    ...sideEffectImports(source).map((specifier) => ({ specifier, typeOnly: false })),
    ...typeImports(source).map((specifier) => ({ specifier, typeOnly: true })),
  ];
}

/**
 * True for a specifier that names Google's API package: whole, by any path inside it, or by its one-API packages and
 * the shared part they are built on. Case is ignored, because macOS's disk finds `node_modules/googleapis` as
 * `GoogleAPIs`, and a path through node_modules counts.
 */
export function namesGoogleapis(specifier: string): boolean {
  return /(^|\/)(googleapis|googleapis-common|@googleapis)(\/|$)/i.test(specifier);
}

/**
 * The file a relative specifier names, as a path from `root`, or null when it names none. A package's name
 * gives null too. Spelled as moduleResolution "bundler" allows: with or without an extension, `.js` for `.ts`,
 * or a folder's index.ts or index.tsx. A query such as Vite's `?url` names the file before it.
 */
export function resolveImport(from: string, specifier: string, root: string = REPO_ROOT): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = posix.join(posix.dirname(from), specifier.replace(/\?.*$/, ""));
  const asTs = base.replace(/\.([cm]?)js(x?)$/, ".$1ts$2");
  for (const candidate of [base, asTs, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
    const abs = join(root, candidate);
    if (existsSync(abs) && statSync(abs).isFile()) return candidate;
  }
  return null;
}

/**
 * The folder a source path belongs to, at the level the layer rules speak of: `tools/<name>`, `shared`,
 * `domain`, `app/server`, `app/web`, `app/api` (src/app/api.ts and src/app/api/) or `sandbox`.
 */
export function folderOf(path: string): string {
  const [top, layer, sub] = path.split("/");
  if (top !== "src" || layer === undefined || sub === undefined) return path;
  if (layer === "tools") return `tools/${sub}`;
  if (layer === "app") return sub === "server" || sub === "web" ? `app/${sub}` : "app/api";
  return layer;
}

/** The layers, bottom first (CLAUDE.md Structure, L1). The sandbox sits on top: it calls everything by design. */
export const LAYERS = ["shared", "domain", "tools", "app", "sandbox"] as const;

export function layerOf(folder: string): string {
  return folder.split("/")[0]!;
}

/**
 * True when an import from one folder into another breaks the layer rules, so the frozen list must name it:
 * an import that points up a layer, one tool into another (L2), or the app into a tool (L3: only the listed
 * run-step modules). Within the app, and from the sandbox, anything goes. An import into a place no layer
 * owns, such as scripts/, a file directly under src/ or package.json, is watched too: nothing says it points down.
 */
export function crossesBoundary(fromFolder: string, toFolder: string): boolean {
  if (fromFolder === toFolder) return false;
  const from = layerOf(fromFolder);
  const to = layerOf(toFolder);
  if (from === "sandbox") return false;
  const rank = (layer: string) => (LAYERS as readonly string[]).indexOf(layer);
  if (rank(to) < 0) return true;
  if (from === "app" && to === "tools") return true;
  if (from === to) return from === "tools";
  return rank(to) > rank(from);
}

export interface FileEdge {
  from: string;
  to: string;
  /** Import statements from `from` that name `to`. */
  imports: number;
  /** How many of them are `import type` or `export type`. */
  typeOnly: number;
}

export interface Unresolved {
  from: string;
  specifier: string;
}

/** Every import between two files under `dir`, one edge per pair of files, and the relative imports that name no file. */
export function fileEdges(dir = "src", root: string = REPO_ROOT): { edges: FileEdge[]; unresolved: Unresolved[] } {
  const byPair = new Map<string, FileEdge>();
  const unresolved: Unresolved[] = [];
  for (const from of sourceFiles(dir, root)) {
    for (const { specifier, typeOnly } of importsOf(readFileSync(join(root, from), "utf8"))) {
      if (!specifier.startsWith(".")) continue;
      const to = resolveImport(from, specifier, root);
      if (to === null) {
        unresolved.push({ from, specifier });
        continue;
      }
      const key = `${from}\0${to}`;
      const edge = byPair.get(key) ?? { from, to, imports: 0, typeOnly: 0 };
      edge.imports++;
      if (typeOnly) edge.typeOnly++;
      byPair.set(key, edge);
    }
  }
  return { edges: [...byPair.values()], unresolved };
}

/** An edge's line in the frozen list: `from → to`, with ` (types)` when every import in it is type-only. */
export function edgeKey(edge: FileEdge): string {
  return `${edge.from} → ${edge.to}${edge.typeOnly === edge.imports ? " (types)" : ""}`;
}

/** The edges the layer rules watch: those whose folders `crossesBoundary`. */
export function boundaryEdges(edges: readonly FileEdge[]): FileEdge[] {
  return edges.filter((e) => crossesBoundary(folderOf(e.from), folderOf(e.to)));
}

/**
 * The folder cycles among the tools, `shared` and `domain`: each strongly connected group of two or more
 * folders, its members sorted, the groups sorted. Type-only imports count: a cycle of types still ties the
 * folders together. `real-ports.ts` is left out: it is where the real ports are put together, the one
 * shared file the rules let import a tool, and counting it would put `shared` in a cycle with every tool it
 * builds. `layers` narrows the folders looked at, such as the tools alone.
 */
export function folderCycles(
  edges: readonly FileEdge[],
  layers: readonly string[] = ["tools", "shared", "domain"],
): string[][] {
  const inScope = (folder: string) => layers.includes(layerOf(folder));
  const next = new Map<string, Set<string>>();
  for (const e of edges) {
    if (e.from === COMPOSITION_ROOT) continue;
    const [a, b] = [folderOf(e.from), folderOf(e.to)];
    if (a === b || !inScope(a) || !inScope(b)) continue;
    if (!next.has(a)) next.set(a, new Set());
    if (!next.has(b)) next.set(b, new Set());
    next.get(a)!.add(b);
  }
  return stronglyConnected(next)
    .filter((group) => group.length > 1)
    .map((group) => group.sort())
    .sort((x, y) => x.join().localeCompare(y.join()));
}

/** The shared file that puts the real ports together, and so may import a tool (CLAUDE.md Structure). */
export const COMPOSITION_ROOT = "src/shared/real-ports.ts";

/** Tarjan's strongly connected components. */
function stronglyConnected(next: Map<string, Set<string>>): string[][] {
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const groups: string[][] = [];
  const visit = (v: string): void => {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
    for (const w of next.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
    }
    if (low.get(v) === index.get(v)) {
      const group: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        group.push(w);
      } while (w !== v);
      groups.push(group);
    }
  };
  for (const v of [...next.keys()].sort()) if (!index.has(v)) visit(v);
  return groups;
}

function toPosix(path: string): string {
  return path.split(sep).join("/");
}
