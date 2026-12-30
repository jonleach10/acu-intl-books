import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findImportViolations } from "./helpers/import-graph";

const REPO_ROOT = resolve(import.meta.dirname, "..");

/**
 * The modules that hold the run functions the sandbox calls, in the order of "The run" in
 * docs/sandbox.md.
 */
const RUN_MODULES = [
  ["runImport", "src/tools/import-bank-statement/run.ts"],
  ["runFillCategories", "src/tools/fill-categories/run.ts"],
  ["runAmazonReceipts", "src/tools/amazon-receipts/run.ts"],
  ["runSplit", "src/tools/receipts-inbox/split.ts"],
  ["pullEmail", "src/tools/receipts-inbox/pull-email.ts"],
  ["runPull", "src/tools/receipts-inbox/pull.ts"],
  ["runFile", "src/tools/receipts-inbox/run.ts"],
  ["markNoReceipt", "src/tools/receipts-inbox/no-receipt.ts"],
  ["runLabelEmail", "src/tools/receipts-inbox/label-email.ts"],
  ["runCashBalance", "src/tools/cash-balance/run.ts"],
  ["runDuplicateScan", "src/tools/duplicate-scan/run.ts"],
  ["runGapExport", "src/tools/gap-export/run.ts"],
] as const;

/** The report builders the sandbox writes its reports with, step 11 of "The run". */
const REPORT_MODULES = [
  "src/shared/report.ts",
  "src/tools/import-bank-statement/import-report.ts",
  "src/tools/amazon-receipts/receipts-report.ts",
  "src/tools/receipts-inbox/report.ts",
  "src/tools/duplicate-scan/report.ts",
] as const;

describe("the run functions the sandbox calls", () => {
  it.each(RUN_MODULES)("%s imports cleanly, with no route to Google, Amazon or the real config", (_fn, module) => {
    expect(findImportViolations([join(REPO_ROOT, module)], REPO_ROOT)).toEqual([]);
  });

  it.each(REPORT_MODULES)("the report builder %s imports cleanly", (module) => {
    expect(findImportViolations([join(REPO_ROOT, module)], REPO_ROOT)).toEqual([]);
  });
});

describe("the local app", () => {
  it("the server the sandbox drives through Seam 1, src/app/server/app.ts, imports cleanly", () => {
    expect(findImportViolations([join(REPO_ROOT, "src/app/server/app.ts")], REPO_ROOT)).toEqual([]);
  });

  it.each(["src/app/server/setup.ts", "src/app/server/routes/setup.ts", "src/sandbox/fakes/setup.ts"])(
    "its first run, %s, imports cleanly (#78, 78d): the real sign-in and Drive client are main.ts's",
    (module) => {
      expect(findImportViolations([join(REPO_ROOT, module)], REPO_ROOT)).toEqual([]);
    },
  );

  it("the installed app's entry point, main.ts, reaches Google, so it stays out of the sandbox's reach (#78)", () => {
    const reasons = findImportViolations([join(REPO_ROOT, "src/app/server/main.ts")], REPO_ROOT).map((v) => v.reason);
    expect(reasons.length).toBeGreaterThan(0);
  });

  it.each(["src/app/server/amazon.ts", "src/shared/amazon/session.ts", "src/sandbox/fakes/amazon-session.ts"])(
    "its Amazon sign-in, %s, imports cleanly (#69)",
    (module) => {
      expect(findImportViolations([join(REPO_ROOT, module)], REPO_ROOT)).toEqual([]);
    },
  );

  it("its live Amazon window reaches Playwright, so it stays out of the sandbox's reach (#69)", () => {
    const reasons = findImportViolations([join(REPO_ROOT, "src/shared/amazon/live-window.ts")], REPO_ROOT).map(
      (v) => v.reason,
    );
    expect(reasons).toContainEqual(expect.stringMatching(/Playwright package/));
  });

  it("its entry point builds the real ports, so it stays out of the sandbox's reach", () => {
    const reasons = findImportViolations([join(REPO_ROOT, "src/app/server/index.ts")], REPO_ROOT).map((v) => v.reason);
    expect(reasons).toContainEqual(expect.stringMatching(/Google wrapper|loadConfig/));
  });
});

describe("the port factories", () => {
  it.each(["src/shared/ports.ts", "src/shared/program.ts", "src/sandbox/fakes/ports.ts"])(
    "the contract and the fake factory, %s, import cleanly",
    (module) => {
      expect(findImportViolations([join(REPO_ROOT, module)], REPO_ROOT)).toEqual([]);
    },
  );

  it("the real factory reaches the Google wrappers, so it stays in its own module, out of the sandbox's reach", () => {
    const reasons = findImportViolations([join(REPO_ROOT, "src/shared/real-ports.ts")], REPO_ROOT).map((v) => v.reason);
    expect(reasons).toContainEqual(expect.stringMatching(/Google wrapper/));
    expect(reasons).toContainEqual(expect.stringMatching(/app's live Amazon window/));
  });
});
