// The sandbox's step for cash withdrawals at the bank import, which isn't in its run yet (app-steps/cash-lines.ts). Synthetic
// data only.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { driveAppCashLines } from "../src/sandbox/app-steps/cash-lines";
import { finishedDemo } from "../src/sandbox/run";
import { resolveSpreadsheet } from "../src/shared/config";
import { WHOLE_CYCLE } from "./helpers/whole-cycle";

it("a demo month with a card fee can be Done after it", WHOLE_CYCLE, async () => {
  const root = mkdtempSync(join(tmpdir(), "sandbox-cash-lines-"));
  try {
    const { ports, program, toolSpreadsheetId, bank } = await finishedDemo({ seed: 1, root });
    const withTool = { ...program, testToolSpreadsheetId: toolSpreadsheetId };
    const { id } = resolveSpreadsheet(program, {});
    const { steps, ok } = await driveAppCashLines(withTool, ports, id, bank, { today: "2026-11-02", log: () => {} });
    expect(steps.map((s) => s.result)).toEqual([
      "finished, 1 kept, 1 imported, 1 months, 1 marked; 2 lines added to the Cash tab",
      "Waiting",
      "Done",
    ]);
    expect(ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
