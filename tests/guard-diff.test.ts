// The checks on a change: added lines and their numbers, new paths, scan and table files, and the allow list.
// Synthetic values only.

import { describe, expect, it } from "vitest";
import { addedLines, diffFindings, keptPaths } from "../scripts/guard/diff";
import { TermIndex } from "../scripts/guard/lists";
import { claudeLogin, githubToken } from "./guard-plants";

const NONE = { files: [], shapeFiles: [] };
const index = new TermIndex([["canary person", "payee"]]);

const UNIFIED = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -3,0 +4,2 @@ function f() {",
  "+const iban = 'GB33BUKB20201555555555';",
  "+const ok = 1;",
  "@@ -10 +12 @@",
  "-old",
  "+++ starts like a header but is an added line, Canary Person",
  "\\ No newline at end of file",
  "diff --git a/gone.ts b/gone.ts",
  "deleted file mode 100644",
  "--- a/gone.ts",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-Canary Person",
  'diff --git "a/docs/odd \\"name\\".md" "b/docs/odd \\"name\\".md"',
  "new file mode 100644",
  "--- /dev/null",
  '+++ "b/docs/odd \\"name\\".md"',
  "@@ -0,0 +1 @@",
  "+caf\\303\\251",
].join("\n");

describe("addedLines", () => {
  it("gives each added line its path and its line in the new file, and skips deletions", () => {
    expect(addedLines(UNIFIED)).toEqual([
      { path: "src/a.ts", line: 4, text: "const iban = 'GB33BUKB20201555555555';" },
      { path: "src/a.ts", line: 5, text: "const ok = 1;" },
      { path: "src/a.ts", line: 12, text: "++ starts like a header but is an added line, Canary Person" },
      { path: 'docs/odd "name".md', line: 1, text: "caf\\303\\251" },
    ]);
  });
});

describe("addedLines and a path with a space", () => {
  it("drops the tab git puts after such a path, so the allow list still matches it", () => {
    const unified = "diff --git a/odd name.ts b/odd name.ts\n+++ b/odd name.ts\t\n@@ -0,0 +1 @@\n+x";
    expect(addedLines(unified)).toEqual([{ path: "odd name.ts", line: 1, text: "x" }]);
  });
});

describe("keptPaths", () => {
  it("lists added and changed paths, not deleted ones", () => {
    expect(keptPaths("M\0src/a.ts\0D\0gone.ts\0A\0new.ts\0")).toEqual(["src/a.ts", "new.ts"]);
  });
});

describe("diffFindings", () => {
  const nameStatusZ = 'M\0src/a.ts\0D\0gone.ts\0A\0docs/odd "name".md\0';

  it("finds shapes and terms in added lines, never in deleted ones", () => {
    expect(diffFindings({ unified: UNIFIED, nameStatusZ }, index, NONE)).toEqual([
      { kind: "bank-id", path: "src/a.ts", line: 4 },
      { kind: "term:payee", path: "src/a.ts", line: 12 },
    ]);
  });

  it("checks a new path's own name, and refuses a scan or table file unless allowed", () => {
    const change = {
      unified: "",
      nameStatusZ: "A\0tests/fixtures/Canary Person.json\0A\0tests/scan.PDF\0A\0data/x.csv\0",
    };
    expect(diffFindings(change, index, NONE)).toEqual([
      { kind: "term:payee", path: "tests/fixtures/Canary Person.json" },
      { kind: "file-type", path: "tests/scan.PDF" },
      { kind: "file-type", path: "data/x.csv" },
    ]);
    const allow = { files: ["tests/scan.PDF", "data/"], shapeFiles: [] };
    expect(diffFindings(change, index, allow)).toEqual([
      { kind: "term:payee", path: "tests/fixtures/Canary Person.json" },
    ]);
  });

  it("skips the shapes in an allowed file but keeps the terms", () => {
    const allow = { files: [], shapeFiles: ["src/a.ts"] };
    expect(diffFindings({ unified: UNIFIED, nameStatusZ }, index, allow)).toEqual([
      { kind: "term:payee", path: "src/a.ts", line: 12 },
    ]);
  });

  it("still refuses a login's or a token's shape in an allowed file: they are credentials, not fixtures", () => {
    const unified = [
      "diff --git a/src/a.ts b/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -0,0 +1,2 @@",
      `+const login = "${claudeLogin()}";`,
      `+const token = "${githubToken()}";`,
    ].join("\n");
    const allow = { files: [], shapeFiles: ["src/a.ts"] };
    expect(diffFindings({ unified, nameStatusZ: "A\0src/a.ts\0" }, index, allow)).toEqual([
      { kind: "claude-login", path: "src/a.ts", line: 1 },
      { kind: "github-token", path: "src/a.ts", line: 2 },
    ]);
  });

  it("leaves long numbers in code alone", () => {
    const unified = "diff --git a/x.ts b/x.ts\n+++ b/x.ts\n@@ -0,0 +1 @@\n+const big = 123456789012;";
    expect(diffFindings({ unified, nameStatusZ: "A\0x.ts\0" }, index, NONE)).toEqual([]);
  });
});
