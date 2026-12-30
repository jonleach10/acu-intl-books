// Free reading never leaves the Mac. It is handed a scan's text and gives back an answer, so nothing in
// src/shared/reading/free/ may reach a package, a node: module, a global that sends, runs or prints, or any repo file
// but the few listed here. A receipt's text can then go nowhere: not to a server, a file, a process or a log.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { importClosure } from "./helpers/import-closure";
import { sourceFiles } from "./helpers/source-imports";

const FOLDER = "src/shared/reading/free";

/** The only files outside the folder it may load. Each is pure: the test below walks them too. */
const MAY_REACH = [
  "src/shared/bank-ids.ts",
  "src/shared/blackout.ts",
  "src/shared/dates.ts",
  "src/shared/money.ts",
  "src/shared/program-format.ts",
  "src/tools/import-bank-statement/aliases.ts",
  "src/tools/receipts-inbox/match.ts",
];

describe("what free reading can reach", () => {
  const folder = sourceFiles(FOLDER);
  const { files, waysOut } = importClosure(folder);

  it("walks every file in the folder, the reader among them", () => {
    expect(folder).toContain(`${FOLDER}/reader.ts`);
    expect(folder.length).toBeGreaterThanOrEqual(10);
  });

  it("is no package, no node: module and no global that sends, runs or prints", () => {
    expect(waysOut).toEqual([]);
  });

  it("is only the listed files, and each of them", () => {
    expect(files.filter((f) => !f.startsWith(`${FOLDER}/`))).toEqual(MAY_REACH);
  });
});

describe("the walk", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  /** The walk from a planted reader, with the other files beside it. */
  function walk(reader: string, others: Record<string, string> = {}) {
    const root = mkdtempSync(join(tmpdir(), "free-reading-pure-"));
    roots.push(root);
    for (const [path, source] of Object.entries({ [`${FOLDER}/reader.ts`]: reader, ...others })) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), source);
    }
    return importClosure([`${FOLDER}/reader.ts`], root);
  }

  it("catches a planted file that imports node:child_process, however far it is", () => {
    const planted = {
      [`${FOLDER}/amounts.ts`]: 'import { tidy } from "../../tidy";\nexport const a = tidy;\n',
      "src/shared/tidy.ts": 'import { spawn } from "node:child_process";\nexport const tidy = spawn;\n',
    };
    const { files, waysOut } = walk('import { a } from "./amounts";\nexport const r = a;\n', planted);
    expect(waysOut).toEqual(["src/shared/tidy.ts: imports node:child_process"]);
    expect(files).toContain("src/shared/tidy.ts");
  });

  it.each<[string, string, string]>([
    ["a node: module", 'import { readFileSync } from "node:fs";\nreadFileSync("x");', "imports node:fs"],
    ["a built-in without node:", 'import net from "net";\nnet;', "imports net"],
    ["a package", 'import { extractText } from "unpdf";\nextractText;', "imports unpdf"],
    ["a side-effect import", 'import "unpdf";', "imports unpdf"],
    ["a re-export", 'export * from "node:http";', "imports node:http"],
    ["an inline type import, which still loads", 'import { type Server } from "node:http";', "imports node:http"],
    ["a dynamic import", 'export const f = () => import("node:net");', "imports node:net"],
    ["a dynamic import of a made-up path", "export const f = (p: string) => import(p);", "uses import(...)"],
    ["a file that isn't there", 'import { x } from "./gone";\nx;', "imports ./gone"],
    ["fetch", 'export const f = (t: string) => fetch("https://example.org", { body: t });', "uses fetch"],
    ["fetch by another name", "const send = fetch;\nsend;", "uses fetch"],
    ["a global by its name", 'export const f = () => globalThis["fetch"];', "uses globalThis"],
    ["process", 'export const f = () => process.getBuiltinModule("node:fs");', "uses process"],
    ["require", 'export const f = () => require("node:fs");', "uses require"],
    ["eval", "export const f = (t: string) => eval(t);", "uses eval"],
    ["a function from text", 'export const f = () => (() => {}).constructor("return 1")();', "uses constructor"],
    ["the same in brackets", 'export const f = () => (() => {})["constructor"]("return 1")();', "uses constructor"],
    ["the same taken out by name", "const { constructor: make } = () => {};\nmake;", "uses constructor"],
    ["a class that extends a global", "export class Line extends WebSocket {}", "uses WebSocket"],
    [
      "a call in what a class extends",
      "export const f = (t: string) => class extends (console.log(t), Object) {};",
      "uses console",
    ],
    ["an error that holds the text", "export const f = (t: string) => { throw new Error(t); };", "throws"],
    [
      "a shared parser that throws the text",
      'import { parseDate } from "../../dates";\nexport const f = (t: string) => parseDate(t);',
      "uses parseDate",
    ],
    [
      "a call in an expression given type arguments",
      "export const f = (<T>(x: T) => fetch(String(x)))<string>;",
      "uses fetch",
    ],
    ["a built-in parser that throws the text", "export const f = (t: string) => JSON.parse(t);", "uses JSON"],
    ["another", "export const f = (t: string) => BigInt(t);", "uses BigInt"],
    ["a promise that fails with the text", "export const f = (t: string) => Promise.reject(t);", "uses reject"],
    ["a log line", "export const f = (t: string) => console.log(t);", "uses console"],
  ])("catches %s", (_, source, what) => {
    const { waysOut } = walk(source);
    expect(waysOut.some((w) => w.startsWith(`${FOLDER}/reader.ts: ${what}`))).toBe(true);
  });

  it("lets a type through, which is erased, and a property that shares a global's name", () => {
    const { files, waysOut } = walk(
      'import type { Server } from "node:http";\nexport type { Socket } from "node:net";\nexport const f = (r: { process: number; s?: Server }) => r.process;\n',
    );
    expect(waysOut).toEqual([]);
    expect(files).toEqual([`${FOLDER}/reader.ts`]);
  });
});
