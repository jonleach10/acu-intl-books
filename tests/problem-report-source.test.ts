// The problem report module's source (#77, plan 77 §3.3 layer 2): no file in src/shared/problem-report/ reads an
// error's message, only frames.ts reads its stack, and the module stays pure: no Google, no file system, no process
// it starts. The tests on its behaviour can't prove what the code never does; this holds the source to it.

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const DIR = resolve(import.meta.dirname, "../src/shared/problem-report");
const FILES = readdirSync(DIR).filter((f) => f.endsWith(".ts"));

/** A file's code without its comments, so a comment that names a forbidden thing doesn't count. */
function code(file: string): string {
  return readFileSync(resolve(DIR, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("the problem report module's source", () => {
  it("holds the files parts 1 and 2 build", () => {
    expect(FILES.sort()).toEqual([
      "bank-mask.ts",
      "classify.ts",
      "codes.ts",
      "deny.ts",
      "frames.ts",
      "gate.ts",
      "log-summary.ts",
      "report.ts",
      "update-check.ts",
    ]);
  });

  it.each(FILES)("%s never reads an error's message", (file) => {
    const source = code(file);
    expect(source).not.toMatch(/\.message\b/);
    expect(source).not.toMatch(/\[\s*["'`]message["'`]\s*\]/);
    expect(source).not.toMatch(/\{[^}]*\bmessage\b[^}]*\}\s*=/);
    expect(source).not.toMatch(/\bmessage\??:/);
  });

  it.each(FILES.filter((f) => f !== "frames.ts"))("%s never reads an error's stack", (file) => {
    const source = code(file);
    expect(source).not.toMatch(/\bstack\b/);
  });

  it.each(FILES)("%s stays pure: no Google, no file system, no process it starts", (file) => {
    const imports = [...code(file).matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]!);
    for (const from of imports) {
      expect(from, `${file} imports ${from}`).toMatch(/^(\.{1,2}\/|node:url$)/);
      expect(from).not.toMatch(/google\/|googleapis|real-ports|node:fs|node:child_process/);
    }
  });
});
