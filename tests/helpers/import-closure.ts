// Everything a set of files can reach at run time, by parsing their source: each repo file they import, directly or
// through another, and each way out of the repo's own code. Reads source; runs nothing.
//
// Not the sandbox's guard (tests/helpers/import-graph.ts): that one lets packages and node: modules through unless they
// lead to Google or a browser. This one is for code that may reach nothing at all.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { REPO_ROOT, resolveImport } from "./source-imports";

export interface Closure {
  /** Every repo file reached, the entries among them, as paths from the root, sorted. */
  files: string[];
  /** Every way out, as "<file>: <what>", sorted. */
  waysOut: string[];
}

/**
 * Globals that read, send, run or print something, or that lead to one that does. Node has no `window`, and match.ts
 * names its date window so.
 */
const GLOBALS = new Set([
  "fetch",
  "process",
  "globalThis",
  "global",
  "navigator",
  "require",
  "module",
  "eval",
  "Function",
  "WebSocket",
  "EventSource",
  "XMLHttpRequest",
  "Worker",
  "BroadcastChannel",
  "console",
]);

export function importClosure(entries: readonly string[], root: string = REPO_ROOT): Closure {
  const files = new Set(entries);
  const waysOut: string[] = [];
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(join(root, file), "utf8"), ts.ScriptTarget.Latest, true);
    const reach = (specifier: string): void => {
      const target = resolveImport(file, specifier, root);
      if (target === null) waysOut.push(`${file}: imports ${specifier}`);
      else files.add(target);
    };
    const visit = (node: ts.Node): void => {
      // `import type` is erased. An inline `{ type X }` isn't: the module still loads.
      if (ts.isImportDeclaration(node)) {
        if (node.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword) reach(textOf(node.moduleSpecifier));
        return;
      }
      if (ts.isExportDeclaration(node)) {
        if (node.moduleSpecifier && !node.isTypeOnly) reach(textOf(node.moduleSpecifier));
        return;
      }
      if (ts.isImportEqualsDeclaration(node)) waysOut.push(`${file}: uses import =`);
      // A type can't run anything, whatever it is called. What a class extends runs, and so does an expression given type
      // arguments, though TypeScript calls both types.
      if (
        ts.isTypeNode(node) &&
        !(ts.isExpressionWithTypeArguments(node) && !ts.isInterfaceDeclaration(node.parent.parent))
      )
        return;
      if (node.kind === ts.SyntaxKind.ImportKeyword) {
        const call = node.parent;
        const [path] = ts.isCallExpression(call) ? call.arguments : [];
        if (path && ts.isStringLiteralLike(path)) reach(path.text);
        else waysOut.push(`${file}: uses import(...) or import.meta`);
      }
      if (ts.isMetaProperty(node)) waysOut.push(`${file}: uses ${node.getText(source)}`);
      if (ts.isIdentifier(node) && GLOBALS.has(node.text) && !isOwnName(node))
        waysOut.push(`${file}: uses ${node.text}`);
      // `x.constructor("...")` makes a function from text, however the name is written.
      if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === "constructor")
        waysOut.push(`${file}: uses constructor`);
      // An error's message ends in a log, and could hold what the code was given. So the entries throw nothing, and call
      // no parser that throws what it couldn't read: the two shared ones (their tryParse... twins don't), nor JavaScript's
      // own. Nor do they reject a promise.
      if (entries.includes(file)) {
        if (ts.isThrowStatement(node)) waysOut.push(`${file}: throws`);
        if (ts.isIdentifier(node) && /^(?:parse(?:Date|Money)|JSON|BigInt|reject)$/.test(node.text))
          waysOut.push(`${file}: uses ${node.text}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { files: [...files].sort(), waysOut: [...new Set(waysOut)].sort() };
}

function textOf(node: ts.Expression): string {
  return ts.isStringLiteralLike(node) ? node.text : node.getText();
}

/** True for a property's or a key's name, such as `row.process`: it isn't the global. */
function isOwnName(node: ts.Identifier): boolean {
  const { parent } = node;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isPropertySignature(parent) && parent.name === node)
  );
}
