// The sandbox's structural guard (docs/sandbox.md, Guards). It walks the import graph from a set of
// entry files and reports every path to something the sandbox must never reach. It parses source
// and never runs it. Weakening it is a one-way door (CLAUDE.md, door 12).
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import ts from "typescript";

export interface SourceFs {
  /** True when the path is a file. Must not read its contents. */
  isFile(path: string): boolean;
  read(path: string): string;
  /** The path with every link resolved, spelled as the disk stores it. Without it, a path is its own real path. */
  realpath?(path: string): string;
}

export const DISK_FS: SourceFs = {
  isFile: (p) => existsSync(p) && statSync(p).isFile(),
  read: (p) => readFileSync(p, "utf8"),
  // The native call asks the disk, so on macOS it returns the stored spelling: an import written `./ſhots/x`
  // (long s, which the disk folds to s) comes back as `shots/x` and meets the rules. The JS realpath keeps the
  // spelling as written.
  realpath: (p) => realpathSync.native(p),
};

export interface Violation {
  /** Repo-relative paths from the entry file to the offending module, or to the import that can't be followed. */
  chain: string[];
  reason: string;
}

/** Every binding of the target module, as `import * as`, `export *` or a dynamic import gives. */
const ALL = "*";

interface Edge {
  specifier: string;
  /** Absolute path, or null when the import can't be followed. */
  target: string | null;
  /** The target's exports this import binds by name, or ALL. Empty for a side-effect import. */
  names: string[];
  /** Why the edge can't be followed, when it can't. */
  problem?: string;
}

/**
 * Why the sandbox must never reach this repo-relative path, or null. Paths compare ignoring case,
 * because macOS's disk opens `Config.json` as `config.json`.
 */
function forbiddenTarget(rel: string, names: readonly string[]): string | null {
  const lower = rel.toLowerCase();
  if (lower === ".." || lower.startsWith("../") || isAbsolute(rel)) {
    return "a file outside the repo, such as a program's real data";
  }
  if (lower.split("/").includes("node_modules")) {
    return "a file inside node_modules, reached by a path, which the package rule can't see";
  }
  return forbiddenModule(lower) ?? forbiddenBinding(lower, names);
}

/** A module the sandbox must never reach, by lower-case repo-relative path. */
function forbiddenModule(rel: string): string | null {
  if (rel.startsWith("src/shared/google/")) return "a Google wrapper (src/shared/google/*)";
  if (rel === "src/tools/amazon-receipts/amazon-port.ts") return "the live Amazon port";
  // #69: the admin's Amazon sign-in window and profile. The package rule already blocks it; this names it too.
  if (rel === "src/shared/amazon/live-window.ts") return "the app's live Amazon window, which opens the Amazon profile";
  if (rel === "src/shared/reading/mac-text-program.ts") return "the Mac's text reader, which starts a program";
  if (rel === "src/shared/reading/picture-program.ts") return "the Mac's picture tool, which starts a program";
  if (/^src\/tools\/[^/]+\/index\.ts$/.test(rel)) {
    return "a tool's entry point, which reads config.json and the alias file and runs when imported";
  }
  if (rel === "config.json" || rel === "config/vendor-aliases.json") return `the real ${rel}`;
  return null;
}

/**
 * The packages the repo uses to reach Google and a browser (package.json). A bare specifier is
 * blocked when it is one of these, or a subpath of one, such as `googleapis/build/...`.
 */
const FORBIDDEN_PACKAGES = [
  "googleapis",
  "googleapis-common",
  "@googleapis",
  "google-auth-library",
  "playwright",
  "playwright-core",
  "@playwright",
];

/**
 * The one exception to the package rule (door 12): the screenshot stage's browser.
 * Only this file may import this package, by exactly this specifier, and only when the file is really at this
 * path (a link to it from elsewhere gets nothing). `playwright-core`, `@playwright/*` and subpaths stay blocked.
 */
export const ALLOWED_BROWSER = {
  package: "playwright",
  importer: "src/sandbox/shots/browser.ts",
  /** The browser's folder is one way in: nothing outside it may import anything in it, so `sandbox:run` never can. */
  folder: "src/sandbox/shots/",
} as const;

const inShotsFolder = (rel: string): boolean => rel.toLowerCase().startsWith(ALLOWED_BROWSER.folder);

/**
 * Names no file in the shots folder may contain, compared ignoring case (pr-review of 59f09d2). The folder gets a
 * page from browser.ts, and the import rules can't see method calls, so these keep any of its files from reaching
 * past that page: to the context (to lift the request filter), to a browser type (to start an unfenced browser),
 * to a saved profile such as the Amazon session, or to a browser that's already running.
 */
export const SHOTS_FORBIDDEN_NAMES = [
  ".context(",
  "unroute",
  "browserType",
  "launchPersistentContext",
  "userDataDir",
  ".profiles",
  "connectOverCDP",
  ".connect(",
  "launchServer",
  "firefox",
  "webkit",
] as const;

function forbiddenShotsNames(source: string): string[] {
  const lower = source.toLowerCase();
  return SHOTS_FORBIDDEN_NAMES.filter((name) => lower.includes(name.toLowerCase()));
}

/** Names compare ignoring case, because macOS's disk finds `node_modules/googleapis` as `GoogleAPIs`. */
function forbiddenPackage(specifier: string): string | null {
  const lower = specifier.toLowerCase();
  const blocked = FORBIDDEN_PACKAGES.some((p) => lower === p || lower.startsWith(`${p}/`));
  return blocked ? "a Google or Playwright package, which can reach Google or a real browser" : null;
}

/**
 * Node's module built-in. Its `createRequire` makes a require under any name, which the walker
 * can't follow, so the sandbox may not bind it at all: not by name, `*`, default or a dynamic import.
 */
function forbiddenCreateRequire(specifier: string, names: readonly string[]): string | null {
  if (!["module", "node:module"].includes(specifier.toLowerCase())) return null;
  const binds = names.some((n) => n === ALL || n === "default" || n === "createRequire");
  return binds ? "createRequire from Node's module built-in, which can load a file the walker can't follow" : null;
}

/** Exports the sandbox must never bind, by module. Pure parts of the same module stay allowed. */
const FORBIDDEN_BINDINGS: Record<string, { names: string[]; reason: string }> = {
  "src/shared/config.ts": { names: ["loadConfig"], reason: "loadConfig, which reads config.json from disk" },
};

export function findImportViolations(
  entries: readonly string[],
  repoRoot: string,
  fs: SourceFs = DISK_FS,
): Violation[] {
  const rel = (abs: string): string => relative(repoRoot, abs).split(sep).join("/");
  const realpath = (abs: string): string => fs.realpath?.(abs) ?? abs;
  const realRoot = realpath(repoRoot);
  const realRel = (abs: string): string => relative(realRoot, realpath(abs)).split(sep).join("/");
  const violations: Violation[] = [];
  const parent = new Map<string, string | null>();
  const queue: string[] = [];
  for (const entry of entries) {
    parent.set(entry, null);
    queue.push(entry);
  }
  const chainTo = (abs: string): string[] => {
    const chain: string[] = [];
    for (let at: string | null | undefined = abs; at; at = parent.get(at)) chain.unshift(rel(at));
    return chain;
  };

  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    const isBrowser = rel(file) === ALLOWED_BROWSER.importer && realRel(file) === ALLOWED_BROWSER.importer;
    const fromShots = inShotsFolder(rel(file)) && inShotsFolder(realRel(file));
    if (inShotsFolder(rel(file)) || inShotsFolder(realRel(file))) {
      const names = forbiddenShotsNames(fs.read(file));
      if (names.length > 0) {
        const reason = `names ${names.join(", ")} in ${ALLOWED_BROWSER.folder}, which can reach past browser.ts's fenced page`;
        violations.push({ chain: chainTo(file), reason });
      }
    }
    for (const edge of importsOf(file, fs, isBrowser)) {
      if (edge.target === null) {
        const reason = edge.problem ?? "an import that doesn't resolve";
        violations.push({ chain: [...chainTo(file), edge.specifier], reason });
        continue;
      }
      // A link is judged by where it is written and by where it really leads.
      const target = rel(edge.target);
      const real = realRel(edge.target);
      if (!fromShots && (inShotsFolder(target) || inShotsFolder(real))) {
        const reason = `a module in ${ALLOWED_BROWSER.folder}, which only that folder may import, because its browser.ts runs Chromium`;
        violations.push({ chain: [...chainTo(file), target], reason });
        continue;
      }
      const reason = forbiddenTarget(target, edge.names);
      if (reason) {
        violations.push({ chain: [...chainTo(file), target], reason });
        continue;
      }
      const linkReason = real === target ? null : forbiddenTarget(real, edge.names);
      if (linkReason) {
        violations.push({ chain: [...chainTo(file), target, real], reason: `${linkReason}, reached through a link` });
        continue;
      }
      if (isSource(edge.target) && !parent.has(edge.target)) {
        parent.set(edge.target, file);
        queue.push(edge.target);
      }
    }
  }
  return violations;
}

function forbiddenBinding(target: string, names: readonly string[]): string | null {
  const rule = FORBIDDEN_BINDINGS[target];
  if (!rule) return null;
  return names.some((n) => n === ALL || rule.names.includes(n)) ? rule.reason : null;
}

/**
 * Every import that survives to runtime. `import type` and `export type` are left out: they are
 * erased, so they can't build a client. An inline `import { type X }` is kept, because with
 * `verbatimModuleSyntax` the import itself stays and loads the module.
 */
function importsOf(file: string, fs: SourceFs, isBrowser: boolean): Edge[] {
  const source = ts.createSourceFile(file, fs.read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edges: Edge[] = [];
  const add = (specifier: string, names: string[]): void => {
    if (isRelative(specifier)) edges.push({ specifier, target: resolveImport(file, specifier, fs), names });
    else if (isBrowser && specifier === ALLOWED_BROWSER.package) return;
    else {
      const problem = forbiddenPackage(specifier) ?? forbiddenCreateRequire(specifier, names);
      if (problem) edges.push({ specifier, target: null, names, problem });
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!node.importClause?.isTypeOnly) add(node.moduleSpecifier.text, importedNames(node.importClause));
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      if (!node.isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
        add(node.moduleSpecifier.text, exportedNames(node.exportClause));
      }
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const expr = node.moduleReference.expression;
      if (!node.isTypeOnly && ts.isStringLiteral(expr)) add(expr.text, [ALL]);
    } else if (ts.isCallExpression(node) && isImportCall(node)) {
      const arg = node.arguments[0];
      if (arg && ts.isStringLiteralLike(arg)) add(arg.text, [ALL]);
      else
        edges.push({
          specifier: node.getText(source),
          target: null,
          names: [ALL],
          problem: "an import whose path isn't a plain string",
        });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return edges;
}

function importedNames(clause: ts.ImportClause | undefined): string[] {
  if (!clause) return [];
  const names = clause.name ? ["default"] : [];
  const bindings = clause.namedBindings;
  if (bindings && ts.isNamespaceImport(bindings)) return [ALL];
  for (const el of bindings?.elements ?? []) {
    if (!el.isTypeOnly) names.push((el.propertyName ?? el.name).text);
  }
  return names;
}

function exportedNames(clause: ts.NamedExportBindings | undefined): string[] {
  if (!clause || ts.isNamespaceExport(clause)) return [ALL];
  return clause.elements.filter((el) => !el.isTypeOnly).map((el) => (el.propertyName ?? el.name).text);
}

/** `import("…")` or `require("…")`. */
function isImportCall(call: ts.CallExpression): boolean {
  if (call.expression.kind === ts.SyntaxKind.ImportKeyword) return true;
  return ts.isIdentifier(call.expression) && call.expression.text === "require";
}

function isSource(path: string): boolean {
  return /\.(c|m)?tsx?$/.test(path);
}

function isRelative(specifier: string): boolean {
  return specifier.startsWith(".") || specifier.startsWith("/");
}

function resolveImport(from: string, specifier: string, fs: SourceFs): string | null {
  const base = join(dirname(from), specifier);
  // TypeScript lets "./x.js" name "./x.ts".
  const asTs = base.replace(/\.(c|m)?js$/, ".$1ts");
  for (const candidate of [base, asTs, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
    if (fs.isFile(candidate)) return candidate;
  }
  return null;
}
