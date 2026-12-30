// The comment ratchet: references to tickets, plan questions and sections in comments under src/ may fall but
// never rise above the baseline beside this file. The counter's and the ratchet's own tests follow.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BASELINE, countReferences, measure, ratchet, readBaseline, writeBaseline } from "./helpers/comment-references";

describe("the comment ratchet on src/", () => {
  it("counts no more references in src comments than the baseline", () => {
    const failure = ratchet(measure(), readBaseline(BASELINE));
    if (failure !== null) expect.fail(failure);
  });

  it("keeps a baseline whose total is the sum of its files, each above 0, in sorted order", () => {
    const baseline = readBaseline(BASELINE);
    const counts = Object.values(baseline.files);
    expect(counts.every((n) => Number.isInteger(n) && n > 0)).toBe(true);
    expect(baseline.total).toBe(counts.reduce((a, b) => a + b, 0));
    expect(Object.keys(baseline.files)).toEqual(Object.keys(baseline.files).sort());
  });
});

/** A fake repo in a temp folder, with the files given under it. */
function fakeTree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "books-comment-ratchet-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const BEFORE = {
  "src/a.ts": "// from #1 and Q2\nexport const a = 1;\n",
  "src/web/b.tsx": "export const B = () => <p>{/* §3 */}</p>;\n",
  "src/web/c.css": "/* #4 */\n.c {\n  color: #fff;\n}\n",
  "src/web/d.png": "// #5 isn't read: not a source file",
  "tests/e.ts": "// #6 is outside src/\n",
};

describe("measure", () => {
  it("counts per file and in total, .ts, .tsx and .css under src/ only, leaving out files with none", () => {
    const root = fakeTree({ ...BEFORE, "src/f.ts": "export const f = '#7';\n" });
    expect(measure("src", root)).toEqual({
      total: 4,
      files: { "src/a.ts": 2, "src/web/b.tsx": 1, "src/web/c.css": 1 },
    });
  });
});

describe("ratchet", () => {
  const baseline = { total: 4, files: { "src/a.ts": 2, "src/web/b.tsx": 1, "src/web/c.css": 1 } };

  it("fails on a reference planted in a new file, naming it, both totals and what to do", () => {
    const root = fakeTree({ ...BEFORE, "src/new.ts": "// see #99\nexport const n = 1;\n" });
    const failure = ratchet(measure("src", root), baseline);
    expect(failure).toContain("src/new.ts: 0 → 1");
    expect(failure).toContain("from 4 to 5");
    expect(failure).toContain("Put the ticket, plan, question or review reference in the commit message");
    expect(failure).toContain("state the fact the code can't show without it");
  });

  it("names a file that went up with both counts, and not one that fell", () => {
    const root = fakeTree({
      ...BEFORE,
      "src/a.ts": "export const a = 1;\n",
      "src/web/c.css": "/* #4, #5, #6 and Q8 */\n.c {\n  color: #fff;\n}\n",
    });
    const failure = ratchet(measure("src", root), baseline);
    expect(failure).toContain("src/web/c.css: 1 → 4");
    expect(failure).toContain("from 4 to 5");
    expect(failure).not.toContain("src/a.ts");
    expect(failure).not.toContain("src/web/b.tsx");
  });

  it("passes silently when the count fell below the baseline", () => {
    const log = vi.spyOn(console, "log");
    const warn = vi.spyOn(console, "warn");
    const root = fakeTree({ ...BEFORE, "src/a.ts": "// from Q2\nexport const a = 1;\n" });
    expect(ratchet(measure("src", root), baseline)).toBeNull();
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("passes when the count is at the baseline", () => {
    expect(ratchet(measure("src", fakeTree(BEFORE)), baseline)).toBeNull();
  });
});

describe("writeBaseline", () => {
  it("writes sorted keys, only files above 0, and their sum as the total", () => {
    const root = fakeTree(BEFORE);
    const path = join(root, "baseline.json");
    const { written } = writeBaseline(path, { total: 3, files: { "src/z.ts": 1, "src/a.ts": 2, "src/m.ts": 0 } });
    expect(written).toBe(true);
    const text = readFileSync(path, "utf8");
    expect(text).toBe(`${JSON.stringify({ total: 3, files: { "src/a.ts": 2, "src/z.ts": 1 } }, null, 2)}\n`);
    expect(readBaseline(path)).toEqual({ total: 3, files: { "src/a.ts": 2, "src/z.ts": 1 } });
  });

  it("refuses to raise the total and leaves the file as it was", () => {
    const root = fakeTree(BEFORE);
    const path = join(root, "baseline.json");
    writeBaseline(path, { total: 2, files: { "src/a.ts": 2 } });
    const before = readFileSync(path, "utf8");
    const result = writeBaseline(path, { total: 3, files: { "src/a.ts": 3 } });
    expect(result.written).toBe(false);
    expect(result.message).toContain("from 2 to 3");
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("lowers the total", () => {
    const root = fakeTree(BEFORE);
    const path = join(root, "baseline.json");
    writeBaseline(path, { total: 2, files: { "src/a.ts": 2 } });
    expect(writeBaseline(path, { total: 1, files: { "src/a.ts": 1 } }).written).toBe(true);
    expect(readBaseline(path).total).toBe(1);
  });
});

describe("countReferences", () => {
  it("counts a ticket, a question and a section in a line comment", () => {
    expect(countReferences("const a = 1; // see #12\n", "a.ts")).toBe(1);
    expect(countReferences("// per Q7\nconst a = 1;\n", "a.ts")).toBe(1);
    expect(countReferences("// as §6 says\nconst a = 1;\n", "a.ts")).toBe(1);
    expect(countReferences("// #12, Q7 and §6\nconst a = 1;\n", "a.ts")).toBe(3);
  });

  it("counts in a block comment and a doc block across lines", () => {
    expect(countReferences("/* from #12 */\nconst a = 1;\n", "a.ts")).toBe(1);
    const doc =
      "/**\n * The total.\n * Settled in Q115, see #48.\n */\nexport function f(): number {\n  return 1;\n}\n";
    expect(countReferences(doc, "a.ts")).toBe(2);
    expect(countReferences("// #1\n/** #2 */\nfunction f() {}\n// #3\n/** #4 */\nexport const g = 1;\n", "a.ts")).toBe(
      4,
    );
  });

  it("counts a trailing comment on a code line and one just before a closing bracket", () => {
    expect(countReferences("const a = f(1, /* #3 */ 2);\nconst b = 2; // #4\n", "a.ts")).toBe(2);
    expect(countReferences("call(\n  1,\n  // #5\n);\n", "a.ts")).toBe(1);
    expect(countReferences("const a = 1;\n// #6 at the end", "a.ts")).toBe(1);
  });

  it("doesn't count a reference in a string, a template literal or a regex", () => {
    expect(countReferences('const a = "#12 Q7 §6";\n', "a.ts")).toBe(0);
    expect(countReferences("const a = '// #12';\n", "a.ts")).toBe(0);
    expect(countReferences("const a = `#12 ${b} // #13 /* #14 */`;\n", "a.ts")).toBe(0);
    expect(countReferences("const a = `x ${'#12'} y`;\n", "a.ts")).toBe(0);
    expect(countReferences("const a = `x ${b /* #12 */} y`;\n", "a.ts")).toBe(1);
    expect(countReferences("const r = /#12\\/\\/ Q7/g;\n", "a.ts")).toBe(0);
  });

  it("counts a ticket with a one-letter suffix, in a line comment and a doc comment", () => {
    expect(countReferences("// The carry-over (#65a): cash withdrawn late.\nexport const a = 1;\n", "a.ts")).toBe(1);
    expect(countReferences("/** Logged first (#52b), then #52c. */\nexport const a = 1;\n", "a.ts")).toBe(2);
    expect(countReferences("// see #99a and §2.9\nconst a = 1;\n", "a.ts")).toBe(2);
  });

  it("doesn't count a colour, a word ending in Q and digits, or a section sign with no digit", () => {
    expect(countReferences("// #fff and #1a2b3c and #0f0\n", "a.ts")).toBe(0);
    expect(countReferences("// see the FAQ1 page, § 6 and §x\n", "a.ts")).toBe(0);
  });

  it("in a .tsx file counts a comment in JSX but not JSX text that looks like one", () => {
    const tsx = "export const A = () => (\n  <div>\n    {/* #12 */}\n    // #13 and /* #14 */\n  </div>\n);\n";
    expect(countReferences(tsx, "a.tsx")).toBe(1);
    expect(countReferences('export const B = () => <p title="#12">#13</p>;\n', "b.tsx")).toBe(0);
  });

  it("in a .css file counts a block comment but not a colour or a string", () => {
    const css = '/* see #12 */\n.a {\n  color: #263b2e;\n  content: "/* #13 */";\n}\n/* Q7 */\n';
    expect(countReferences(css, "a.css")).toBe(2);
    expect(countReferences(".b {\n  content: '/* #13';\n  color: #fff; /* #14 */\n}\n", "b.css")).toBe(1);
  });
});
