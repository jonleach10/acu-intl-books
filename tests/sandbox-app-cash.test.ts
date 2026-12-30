// The sandbox's step that files cash receipts in the app (src/sandbox/app-steps/cash.ts), run here until the run has it: it
// waits for the routes to be connected. Demo data only.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { driveAppCash } from "../src/sandbox/app-steps/cash";
import { finishedDemo } from "../src/sandbox/run";
import { resolveSpreadsheet } from "../src/shared/config";
import { WHOLE_CYCLE } from "./helpers/whole-cycle";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("files two cash receipts and undoes one, on a copy, with every cell in the log", WHOLE_CYCLE, async () => {
  const root = mkdtempSync(join(tmpdir(), "app-cash-"));
  roots.push(root);
  const { ports, program, toolSpreadsheetId } = await finishedDemo({ seed: 1, root });
  const { id } = resolveSpreadsheet(program, {});
  const before = JSON.stringify(ports.sheet(id).tabs);
  const toolFolder = ports.drive.files.find((f) => f.id === toolSpreadsheetId)!.folderId;
  const withTool = { ...program, testToolSpreadsheetId: toolSpreadsheetId };
  // Said whole, so that a failure shows what came out another way.
  const { steps, ok, report } = await driveAppCash(withTool, ports, { id, toolFolder }, { today: "", log: () => {} });
  expect([steps.map((s) => [s.did, s.status, s.shows]), ok]).toEqual([
    [
      [
        "File the first receipt",
        200,
        expect.stringMatching(/^filed, doesn't wait; \+1 Cash line; 6 cells changed, 0 /),
      ],
      [
        "File the second receipt",
        200,
        expect.stringMatching(/^filed, doesn't wait; \+1 Cash line; 6 cells changed, 0 /),
      ],
      ["Undo filing the second one", 200, expect.stringMatching(/^open, waits; -1 Cash line; 6 cells changed, 0 /)],
    ],
    true,
  ]);
  expect(report.toString()).toContain("Filed and undone as it should be, and all of it logged: yes.");
  expect(JSON.stringify(ports.sheet(id).tabs)).toBe(before);
});
