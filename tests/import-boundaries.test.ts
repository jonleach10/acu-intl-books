// The import graph is frozen (CLAUDE.md Structure, L1 to L3). Imports point down: the app and the tools, then
// domain/, then shared/. A tool never imports another tool, shared/ imports nothing above it, and the app reaches
// a tool only through a listed run-step module. Today's code breaks these in places, and those imports are listed
// in tests/import-boundaries-list.ts. This test fails on an import across a boundary that isn't listed, on a
// listed one that is gone, and on a folder cycle that isn't today's. Reads source; runs nothing.

import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALLOWED_EDGES, FROZEN_CYCLES, FROZEN_TOOL_CYCLES } from "./import-boundaries-list";
import {
  REPO_ROOT,
  boundaryEdges,
  crossesBoundary,
  edgeKey,
  fileEdges,
  folderCycles,
  folderOf,
  importsOf,
  LAYERS,
  resolveImport,
  valueImports,
  type FileEdge,
} from "./helpers/source-imports";

const { edges, unresolved } = fileEdges();
const measured = boundaryEdges(edges).map(edgeKey).sort();
const listed = Object.keys(ALLOWED_EDGES).sort();

describe("the import graph", () => {
  it("puts every folder of src/ in a known layer", () => {
    const tops = readdirSync(join(REPO_ROOT, "src"), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
    expect(tops.filter((t) => !(LAYERS as readonly string[]).includes(t))).toEqual([]);
  });

  it("follows every relative import in src/", () => {
    expect(unresolved).toEqual([]);
  });

  it("has no import across a boundary that isn't listed", () => {
    expect(measured.filter((k) => !listed.includes(k))).toEqual([]);
  });

  it("lists only imports that are still there, each as it is now", () => {
    expect(listed.filter((k) => !measured.includes(k))).toEqual([]);
  });

  it("gives every listed import a reason", () => {
    expect(Object.entries(ALLOWED_EDGES).filter(([, why]) => why.trim() === "")).toEqual([]);
  });

  it("has no folder cycle but today's", () => {
    expect(folderCycles(edges)).toEqual(FROZEN_CYCLES);
  });

  it("has no cycle among the tools alone but today's", () => {
    // Finer than the one above: shared/ ties most tools into one group, which a new cycle between them can't grow.
    expect(folderCycles(edges, ["tools"])).toEqual(FROZEN_TOOL_CYCLES);
  });
});

describe("the matchers", () => {
  it("tell a type-only import from a value one", () => {
    const source = [
      'import type { A } from "./a";',
      'import { b, type B } from "./b";',
      'export type { C } from "./c";',
      'export * from "./d";',
      'export { e } from "./e";',
      'import "./f.css";',
      'const g = await import("./g");',
      "export type H = { h: string };",
      'import {\n  i,\n  j,\n} from "./ij";',
    ].join("\n");
    expect(importsOf(source)).toEqual([
      { specifier: "./b", typeOnly: false },
      { specifier: "./d", typeOnly: false },
      { specifier: "./e", typeOnly: false },
      { specifier: "./ij", typeOnly: false },
      { specifier: "./g", typeOnly: false },
      { specifier: "./f.css", typeOnly: false },
      { specifier: "./a", typeOnly: true },
      { specifier: "./c", typeOnly: true },
    ]);
  });

  it("aren't fooled by the word from in code, or by a semicolon in a comment in an import's list", () => {
    const source = [
      'import { formatDate } from "./dates";',
      'export function sender(message: Pick<Message, "from" | "date">): string {',
      "  return message.from;",
      "}",
      "import {",
      "  matchReceipts, // The inbox's matcher; B2 moves it.",
      "  type MatchOptions,",
      '} from "./match";',
      'export { rows } from "./rows";',
      'const url = "https://example.org/a"; // a URL is not a comment',
    ].join("\n");
    expect(valueImports(source)).toEqual(["./dates", "./match", "./rows"]);
  });

  it("resolve a specifier with or without an extension, or to a folder's index", () => {
    const from = "src/tools/gap-export/run.ts";
    expect(resolveImport(from, "../../shared/money", REPO_ROOT)).toBe("src/shared/money.ts");
    expect(resolveImport(from, "../../shared/money.js", REPO_ROOT)).toBe("src/shared/money.ts");
    expect(resolveImport(from, "../../shared/money.ts", REPO_ROOT)).toBe("src/shared/money.ts");
    expect(resolveImport(from, "../../shared/no-such-module", REPO_ROOT)).toBeNull();
    expect(resolveImport(from, "googleapis", REPO_ROOT)).toBeNull();
  });

  it("resolve a folder's index.tsx, and a file named with Vite's ?url", () => {
    const root = mkdtempSync(join(tmpdir(), "import-boundaries-"));
    try {
      mkdirSync(join(root, "src/app/web/components"), { recursive: true });
      writeFileSync(join(root, "src/app/web/components/index.tsx"), "export const Tile = 1;\n");
      writeFileSync(join(root, "src/app/web/font.woff2"), "");
      const from = "src/app/web/Months.tsx";
      expect(resolveImport(from, "./components", root)).toBe("src/app/web/components/index.tsx");
      expect(resolveImport(from, "./font.woff2?url", root)).toBe("src/app/web/font.woff2");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("name each file's folder at the level the rules speak of", () => {
    expect(
      [
        "src/tools/receipts-inbox/run.ts",
        "src/tools/amazon-receipts/amazon/pages.ts",
        "src/shared/reading/free/parse.ts",
        "src/app/server/app.ts",
        "src/app/web/main.tsx",
        "src/app/api.ts",
        "src/app/api/runs.ts",
        "src/domain/rows.ts",
        "src/sandbox/fakes/sheets.ts",
      ].map(folderOf),
    ).toEqual([
      "tools/receipts-inbox",
      "tools/amazon-receipts",
      "shared",
      "app/server",
      "app/web",
      "app/api",
      "app/api",
      "domain",
      "sandbox",
    ]);
  });

  it("watch up, sideways between tools, and the app into a tool", () => {
    const crossing: [string, string, boolean][] = [
      ["shared", "tools/a", true],
      ["shared", "domain", true],
      ["shared", "app/server", true],
      ["shared", "sandbox", true],
      ["domain", "tools/a", true],
      ["tools/a", "tools/b", true],
      ["tools/a", "app/server", true],
      ["tools/a", "sandbox", true],
      ["app/server", "tools/a", true],
      ["app/web", "tools/a", true],
      ["tools/a", "tools/a", false],
      ["tools/a", "shared", false],
      ["tools/a", "domain", false],
      ["domain", "shared", false],
      ["app/server", "domain", false],
      ["app/server", "shared", false],
      ["app/web", "app/api", false],
      ["app/server", "app/web", false],
      ["sandbox", "tools/a", false],
      ["sandbox", "app/server", false],
      // A place no layer owns: a script (an entry point, on top), a file directly under src/, package.json.
      ["shared", "scripts/auth.ts", true],
      ["tools/a", "src/main.ts", true],
      ["shared", "package.json", true],
    ];
    expect(crossing.filter(([a, b, want]) => crossesBoundary(a, b) !== want)).toEqual([]);
  });

  it("mark an edge whose every import is type-only", () => {
    const edge = (imports: number, typeOnly: number): FileEdge => ({
      from: "src/a.ts",
      to: "src/b.ts",
      imports,
      typeOnly,
    });
    expect(edgeKey(edge(2, 2))).toBe("src/a.ts → src/b.ts (types)");
    expect(edgeKey(edge(2, 1))).toBe("src/a.ts → src/b.ts");
  });

  it("find folder cycles, leaving out real-ports.ts and folders outside tools, shared and domain", () => {
    const e = (from: string, to: string): FileEdge => ({ from, to, imports: 1, typeOnly: 0 });
    expect(
      folderCycles([
        e("src/tools/a/x.ts", "src/tools/b/y.ts"),
        e("src/tools/b/y.ts", "src/tools/c/z.ts"),
        e("src/tools/c/z.ts", "src/tools/a/x.ts"),
        e("src/tools/d/x.ts", "src/shared/s.ts"),
        e("src/shared/real-ports.ts", "src/tools/d/x.ts"),
        e("src/tools/e/x.ts", "src/app/server/app.ts"),
        e("src/app/server/app.ts", "src/tools/e/x.ts"),
        e("src/shared/t.ts", "src/domain/u.ts"),
        e("src/domain/u.ts", "src/shared/t.ts"),
      ]),
    ).toEqual([
      ["domain", "shared"],
      ["tools/a", "tools/b", "tools/c"],
    ]);
  });
});
