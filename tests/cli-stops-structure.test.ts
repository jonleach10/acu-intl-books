// Every write loop in src/tools/ asks the run lock's `shouldStop`, and this names any that doesn't (architecture.md
// section 2.6). The loops and what counts as a write are read from the code: a loop that reaches a method the write
// path's tables call a write. An entry point that calls `cliRunLocked` must hand the lock's `shouldStop` on. So a new
// command or a new loop is held to it without being added here. Reads source; runs nothing. What a run does when it is
// told to stop is in run-stops.test.ts.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { DRIVE_METHODS } from "../src/shared/write-path/drive";
import { GMAIL_METHODS } from "../src/shared/write-path/gmail";
import { SHEETS_METHODS } from "../src/shared/write-path/run";
import { waitsForRealWork } from "./helpers/real-work";
import { REPO_ROOT, sourceFiles } from "./helpers/source-imports";

waitsForRealWork("Every tool file parsed with TypeScript, and each call followed to what it writes");

/** The write loops that don't ask, each with why it goes on to its end: what it writes is already begun. */
const FINISHES: Readonly<Record<string, string>> = {
  "src/tools/amazon-receipts/upload.ts: for (const name of names)":
    "The folders of one path, made for an upload that has been asked for already",
  "src/tools/receipts-inbox/run.ts: for (const [i, outcome] of written.outcomes.entries())":
    "The moves of scans whose rows are written: a row's scan left in the inbox would be taken for a copy",
  "src/tools/receipts-inbox/run.ts: for (const [i, outcome] of written.outcomes.entries()) #2":
    "The same moves without `recover`, which the loop above makes for the app's step",
  "src/tools/receipts-inbox/run.ts: for (const s of scans) #2":
    "The scans of one such row, inside the loop above: they move together",
  "src/tools/receipts-inbox/run.ts: for (const tab of monthTabs) #2":
    "The chips of those rows again, so that they show the scans' new names",
  "src/tools/receipts-inbox/move-out.ts: for (const { s, name } of names)":
    "A person's own move out of the inbox. No command calls it",
  "src/tools/receipts-inbox/split.ts: for (const [i, bytes] of parts.entries()) #2":
    "The app's split, with marks: the app stops between its steps, and a split that stopped carries on",
  "src/tools/receipts-inbox/by-hand.ts: for (const [fileId, changes] of saving)":
    "The pages of the one receipt an admin's click is about. No command calls it",
  "src/tools/receipts-inbox/cash.ts: for (const { tab, placed } of now.go.tabs)":
    "The bank's withdrawals on the Cash tabs of two years at most, one Change. No command calls it",
};

const WRITE_METHODS = [DRIVE_METHODS, GMAIL_METHODS, SHEETS_METHODS].flatMap((table) =>
  Object.entries(table).flatMap(([name, place]) => (place === "write" ? [name] : [])),
);

const parse = (file: string, source: string) => ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);

function visit(node: ts.Node, see: (node: ts.Node) => void): void {
  see(node);
  node.forEachChild((child) => visit(child, see));
}

/** The name a call goes by: `f` of `f()`, `a.f()` and `a.f?.()`. */
function calledName(node: ts.Node): string | null {
  if (!ts.isCallExpression(node)) return null;
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
}

/** Looking a folder path up without making it: `findFolderPath(drive, path, false)`, and `findMonthFolders` with the same. */
const onlyLooks = (node: ts.Node): boolean =>
  ["findFolderPath", "findMonthFolders"].includes(calledName(node) ?? "") &&
  (node as ts.CallExpression).arguments.at(-1)?.kind === ts.SyntaxKind.FalseKeyword;

function callsAny(node: ts.Node, names: ReadonlySet<string>): boolean {
  let found = false;
  visit(node, (n) => {
    const name = calledName(n);
    if (name !== null && names.has(name) && !onlyLooks(n)) found = true;
  });
  return found;
}

/** Each function with a name, and its body. */
function namedFunctions(root: ts.Node): { name: string; body: ts.Node }[] {
  const found: { name: string; body: ts.Node }[] = [];
  visit(root, (n) => {
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.body && n.name && ts.isIdentifier(n.name))
      found.push({ name: n.name.text, body: n.body });
    if (
      (ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n)) &&
      ts.isIdentifier(n.name) &&
      n.initializer &&
      (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))
    )
      found.push({ name: n.name.text, body: n.initializer.body });
  });
  return found;
}

const isLoop = (n: ts.Node): n is ts.IterationStatement => ts.isIterationStatement(n, false);

/**
 * The write loops of these files that never ask, as "<file>: <the loop's first line>". A loop inside another is held to
 * it too: the outer one's question comes only once for all the inner one writes.
 */
function loopsThatNeverAsk(files: Readonly<Record<string, string>>): string[] {
  const roots = Object.entries(files).map(([file, source]) => ({ file, root: parse(file, source) }));
  const functions = roots.flatMap(({ root }) => namedFunctions(root));
  // A function that calls a write is a write itself, and so on up.
  const writing = new Set(WRITE_METHODS);
  for (let size = 0; size !== writing.size;) {
    size = writing.size;
    for (const { name, body } of functions) if (callsAny(body, writing)) writing.add(name);
  }
  const asking = new Set(["shouldStop"]);
  for (const { name, body } of functions) if (callsAny(body, new Set(["shouldStop"]))) asking.add(name);

  return roots.flatMap(({ file, root }) => {
    const seen = new Map<string, number>();
    const missing: string[] = [];
    const look = (node: ts.Node): void => {
      node.forEachChild(look);
      if (!isLoop(node)) return;
      const head = `${file}: ${node
        .getText(root)
        .slice(0, node.statement.getStart(root) - node.getStart(root))
        .trim()}`;
      const nth = (seen.get(head) ?? 0) + 1;
      seen.set(head, nth);
      if (callsAny(node, writing) && !callsAny(node, asking)) missing.push(nth === 1 ? head : `${head} #${nth}`);
    };
    look(root);
    return missing;
  });
}

const read = (file: string): string => readFileSync(join(REPO_ROOT, file), "utf8");
const TOOL_FILES = Object.fromEntries(sourceFiles("src/tools").map((f) => [f, read(f)]));

/** The calls in an entry point by name, each with its arguments. */
function callsOf(source: string, name: string): ts.CallExpression[] {
  const calls: ts.CallExpression[] = [];
  visit(parse("index.ts", source), (n) => {
    if (calledName(n) === name) calls.push(n as ts.CallExpression);
  });
  return calls;
}

/** True when the lock's own options say the run only reads. */
const readsOnly = (source: string): boolean =>
  callsOf(source, "cliRunLocked").every((c) => /\breadOnly:\s*true\b/.test(c.arguments[1]?.getText() ?? ""));

/** What an entry point that takes the lock leaves out, or null when every run it starts can be stopped. */
function neverHandsItOn(source: string): string | null {
  const runs = callsOf(source, "runLogged");
  if (runs.length === 0) return callsOf(source, "shouldStop").length > 0 ? null : "it never asks";
  const without = runs.filter((r) => !r.arguments[1]?.getText().includes("shouldStop: run.shouldStop"));
  return without.length === 0 ? null : `${without.length} of its ${runs.length} runs don't get shouldStop`;
}

const LOCKED = Object.keys(TOOL_FILES).filter(
  (f) => f.endsWith("/index.ts") && callsOf(TOOL_FILES[f]!, "cliRunLocked").length > 0 && !readsOnly(TOOL_FILES[f]!),
);

describe("a tool that takes the run lock", () => {
  it("is found by the code that starts it", () => {
    expect(LOCKED).toContain("src/tools/tool-setup/index.ts");
  });

  it("hands the lock's shouldStop to every run it starts", () => {
    const offenders = LOCKED.map((f) => [f, neverHandsItOn(TOOL_FILES[f]!)]).filter(([, why]) => why !== null);
    expect(offenders).toEqual([]);
  });

  it("asks it in each of its write loops, but for those that finish what is begun", () => {
    expect(loopsThatNeverAsk(TOOL_FILES).sort()).toEqual(Object.keys(FINISHES).sort());
  });

  it("asks it somewhere, loops or none", () => {
    const folders = LOCKED.map((f) => f.replace(/index\.ts$/, ""));
    const silent = folders.filter(
      (folder) =>
        !Object.entries(TOOL_FILES).some(([f, s]) => f.startsWith(folder) && callsOf(s, "shouldStop").length > 0),
    );
    expect(silent).toEqual([]);
  });
});

describe("the check itself", () => {
  const loop = (body: string) => ({ "a.ts": `async function run() { for (const t of tabs) { ${body} } }` });

  it("names a write loop that never asks, whether it writes itself or through a function in another file", () => {
    expect(loopsThatNeverAsk(loop("await sheets.writeCells(t, []);"))).toEqual(["a.ts: for (const t of tabs)"]);
    expect(
      loopsThatNeverAsk({
        ...loop("await fileOne(t);"),
        "b.ts": "export const fileOne = async (t) => { await move(t); }; async function move(t) { drive.moveFile(t); }",
      }),
    ).toEqual(["a.ts: for (const t of tabs)"]);
    expect(loopsThatNeverAsk({ "a.ts": "while (more) { await gmail.modifyLabels(id, change); }" })).toHaveLength(1);
  });

  it("passes a loop that asks, one whose writing function asks, and one that only reads", () => {
    expect(loopsThatNeverAsk(loop("if (ports.shouldStop?.()) break; await sheets.writeCells(t, []);"))).toEqual([]);
    expect(
      loopsThatNeverAsk({
        ...loop("await one(t);"),
        "b.ts": "async function one(t) { if (shouldStop()) return; drive.upload(t); }",
      }),
    ).toEqual([]);
    expect(loopsThatNeverAsk(loop("await sheets.readCells(t);"))).toEqual([]);
    expect(loopsThatNeverAsk(loop("await findFolderPath(drive, t, false);"))).toEqual([]);
  });

  it("names a write loop inside one that asks, unless it asks too", () => {
    const inner = (body: string) => loop(`if (shouldStop()) break; for (const c of t.chips) { ${body} }`);
    expect(loopsThatNeverAsk(inner("await sheets.writeCells(t, [c]);"))).toEqual(["a.ts: for (const c of t.chips)"]);
    expect(loopsThatNeverAsk(inner("if (shouldStop()) break; await sheets.writeCells(t, [c]);"))).toEqual([]);
    expect(loopsThatNeverAsk(inner("await sheets.readCells(c);"))).toEqual([]);
  });

  it("names an entry point with a run that doesn't get shouldStop", () => {
    const withIt = "runLogged(logging, (p) => go({ p, shouldStop: run.shouldStop }), words);";
    expect(neverHandsItOn(withIt)).toBeNull();
    expect(neverHandsItOn(`${withIt} runLogged(logging, (p) => go({ p }), words);`)).toBe(
      "1 of its 2 runs don't get shouldStop",
    );
    expect(neverHandsItOn("cliRunLocked(config, {}, async () => {});")).toBe("it never asks");
  });
});
