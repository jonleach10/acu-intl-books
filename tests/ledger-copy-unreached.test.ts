// ledger-copy writes a new tab in the tool spreadsheet, once, at go-live, and only support's command may start it: no
// route, run step or script. Follows every import from each file of the app, the tools, shared/ and scripts/. The
// sandbox's own command and the tests may reach it. Reads source; runs nothing.

import { describe, expect, it } from "vitest";
import { fileEdges } from "./helpers/source-imports";

const COPY = "src/tools/ledger-copy/";
const inCopy = (file: string): boolean => file.startsWith(COPY);
const inSandbox = (file: string): boolean => file.startsWith("src/sandbox/");

/** The files outside the copy and the sandbox that reach the copy, each through any number of imports. */
function reachedFrom(edges: readonly { from: string; to: string }[]): string[] {
  const importers = new Map<string, string[]>();
  for (const { from, to } of edges) importers.set(to, [...(importers.get(to) ?? []), from]);
  const reaching = new Set([...importers.keys()].filter(inCopy));
  for (const file of reaching) for (const from of importers.get(file) ?? []) reaching.add(from);
  return [...reaching].filter((f) => !inCopy(f) && !inSandbox(f)).sort();
}

describe("ledger-copy, but for its own command", () => {
  const edges = [...fileEdges("src").edges, ...fileEdges("scripts").edges];

  it("is reached by no other entry point, route, run step or script", () => {
    expect(edges.some((e) => inSandbox(e.from) && inCopy(e.to))).toBe(true);
    expect(reachedFrom(edges)).toEqual([]);
  });

  it("would be found through a file between, the sandbox's too", () => {
    const edge = (from: string, to: string) => ({ from, to });
    expect(
      reachedFrom([
        edge("src/app/server/routes/copy.ts", "src/app/server/copy.ts"),
        edge("src/app/server/copy.ts", `${COPY}run.ts`),
        edge("scripts/demo.ts", "src/sandbox/step.ts"),
        edge("src/sandbox/step.ts", `${COPY}run.ts`),
        edge("src/tools/other/run.ts", "src/shared/money.ts"),
      ]),
    ).toEqual(["scripts/demo.ts", "src/app/server/copy.ts", "src/app/server/routes/copy.ts"]);
  });
});
