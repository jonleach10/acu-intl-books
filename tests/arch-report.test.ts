// `npm run arch:report` (decision pack A2): the architecture page's numbers, on a made-up tree and on the repo.

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { archReport, isCentsSite } from "../scripts/arch-report/report";
import { REPO_ROOT, boundaryEdges, fileEdges } from "./helpers/source-imports";
import { ALLOWED_EDGES, FROZEN } from "./import-boundaries-list";

const TREE = join(REPO_ROOT, "tests/fixtures/arch-report");

describe("arch:report on a made-up tree", () => {
  const report = archReport({
    root: TREE,
    commit: "abc1234",
    allowedEdges: { "x → y": "frozen", "x → z": "A reason" },
    frozenReason: "frozen",
  });

  it("counts the imports across each layer boundary", () => {
    expect(report.commit).toBe("abc1234");
    expect(report.srcLines).toBe(42);
    expect(report.layers).toEqual({
      sharedToTools: { files: 2, imports: 2, typeOnly: 1 },
      toolToTool: { folderEdges: 2, imports: 2 },
      appToTools: { files: 1, imports: 1 },
      toolsOrSharedToApp: 0,
      domainFiles: 1,
    });
  });

  it("gives one edge per pair of folders, marking those that break the rules", () => {
    expect(report.edges).toEqual([
      { from: "app/server", to: "app/api", imports: 1, typeOnly: 1, boundary: false },
      { from: "app/server", to: "tools/alpha", imports: 1, typeOnly: 0, boundary: true },
      { from: "domain", to: "shared", imports: 1, typeOnly: 0, boundary: false },
      { from: "sandbox", to: "tools/beta", imports: 1, typeOnly: 0, boundary: false },
      { from: "shared", to: "tools/alpha", imports: 2, typeOnly: 1, boundary: true },
      { from: "tools/alpha", to: "shared", imports: 1, typeOnly: 0, boundary: false },
      { from: "tools/alpha", to: "tools/beta", imports: 1, typeOnly: 0, boundary: true },
      { from: "tools/beta", to: "tools/alpha", imports: 1, typeOnly: 1, boundary: true },
    ]);
  });

  it("finds the folder cycles, with shared and among the tools alone", () => {
    expect(report.cycles).toEqual([["shared", "tools/alpha", "tools/beta"]]);
    expect(report.toolCycles).toEqual([["tools/alpha", "tools/beta"]]);
  });

  it("counts the hand conversions between euros and cents, and not a percentage", () => {
    expect(report.centsSites).toEqual([{ path: "src/shared/money.ts", count: 1 }]);
  });

  it("gives every tool's entry point and the largest files by lines", () => {
    expect(report.entryPoints).toEqual([{ path: "src/tools/alpha/index.ts", lines: 4 }]);
    expect(report.largestFiles).toEqual([
      { path: "src/tools/alpha/run.ts", lines: 7 },
      { path: "src/app/server/app.ts", lines: 5 },
      { path: "src/tools/beta/names.ts", lines: 5 },
      { path: "src/domain/rows.ts", lines: 4 },
      { path: "src/sandbox/run.ts", lines: 4 },
      { path: "src/shared/ports.ts", lines: 4 },
      { path: "src/shared/real-ports.ts", lines: 4 },
      { path: "src/tools/alpha/index.ts", lines: 4 },
      { path: "src/shared/money.ts", lines: 3 },
      { path: "src/app/api.ts", lines: 2 },
    ]);
  });

  it("counts the frozen list, the invariants naming a guard and the rough edges with a ticket", () => {
    expect(report.frozenList).toEqual({ edges: 2, withReason: 1 });
    expect(report.invariants).toEqual({ total: 3, namingAGuard: 1 });
    expect(report.roughEdges).toEqual({ total: 2, withTicket: 1 });
  });
});

describe("a cents site", () => {
  it("is a multiplication or division by 100 beside a money name", () => {
    for (const line of [
      "missingCents: Math.round(tally.missingAmount * 100),",
      "value: { kind: 'number', value: cents / 100 },",
      "amount?.numberValue != null ? Math.round(amount.numberValue * 100) : null",
      'if (type === "CURRENCY") return formatMoney(Math.round(n * 100));',
      "return euros(g.whole!, '.') * 100;",
      "const feeCents = feeValue === null ? null : Math.round(feeValue * 100);",
    ]) {
      expect([line, isCentsSite(line)]).toEqual([line, true]);
    }
  });

  it("isn't a percentage, a date number or a conversion that names no money", () => {
    for (const line of [
      "aria-valuenow={Math.round(view.progress.share * 100)}",
      "return year * 10_000 + month * 100 + day;",
      "return value === null ? null : Math.round(value * 100);",
      "const total = cents + 1000;",
    ]) {
      expect([line, isCentsSite(line)]).toEqual([line, false]);
    }
  });
});

describe("arch:report on the repo", () => {
  const report = archReport({ root: REPO_ROOT, commit: "head", allowedEdges: ALLOWED_EDGES, frozenReason: FROZEN });

  it("agrees with the import-boundaries test on every import across a boundary", () => {
    const crossing = boundaryEdges(fileEdges().edges);
    const fromLayer = (layer: string) => crossing.filter((e) => e.from.startsWith(`src/${layer}/`));
    const imports = (es: typeof crossing) => es.reduce((n, e) => n + e.imports, 0);
    const sharedToTools = fromLayer("shared").filter((e) => e.to.startsWith("src/tools/"));
    expect(report.layers.sharedToTools.imports).toBe(imports(sharedToTools));
    expect(report.layers.sharedToTools.files).toBe(new Set(sharedToTools.map((e) => e.from)).size);
    expect(report.layers.appToTools.imports).toBe(imports(fromLayer("app")));
    expect(report.layers.toolToTool.imports).toBe(imports(fromLayer("tools")));
    expect(report.frozenList.edges).toBe(Object.keys(ALLOWED_EDGES).length);
    expect(report.edges.filter((e) => e.boundary).reduce((n, e) => n + e.imports, 0)).toBe(imports(crossing));
  });

  it("holds paths, folder names and counts only", () => {
    const strings: string[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === "string") strings.push(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk({ ...report, commit: undefined });
    expect(
      strings.filter(
        (s) => !/^(src\/[\w./-]+|shared|domain|sandbox|tools\/[\w-]+|app\/(server|web|api)|package\.json)$/.test(s),
      ),
    ).toEqual([]);
  });
});
