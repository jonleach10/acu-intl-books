// The receipts-inbox reports on the write path (#52b §2.7, step 7): a logged run's Summary ends with `Log rows` and
// `Refused (filled cell)`, a dry run's has neither (Q-C (a)), and each command's counts in words are one line, used
// both on the console and as the log's `run finished` Why. Synthetic data only.

import { describe, expect, it } from "vitest";
import { parseSummary } from "./helpers/report-summary";
import type { LabelEmailResult } from "../src/tools/receipts-inbox/label-email";
import type { NoReceiptMark } from "../src/tools/receipts-inbox/no-receipt";
import type { PullResult } from "../src/tools/receipts-inbox/pull";
import type { PullEmailResult } from "../src/tools/receipts-inbox/pull-email";
import {
  buildLabelEmailReport,
  buildNoReceiptReport,
  buildPullEmailReport,
  buildPullReport,
  fileSummaryJson,
  fileSummaryLine,
  labelEmailSummaryLine,
  noReceiptSummaryLine,
  pullEmailSummaryLine,
  pullSummaryLine,
} from "../src/tools/receipts-inbox/report";
import type { CashItem, NeedsYouItem } from "../src/tools/receipts-inbox/run";

const LOGGED: [string, number][] = [
  ["Log rows", 5],
  ["Refused (filled cell)", 0],
];

const mark = (detailsWritten: boolean): NoReceiptMark => ({
  tab: "(10) October 2026",
  rowIndex: 4,
  dateText: "01.10.2026",
  vendor: "Demo Bank",
  amountText: "€4.40",
  category: "Bank Fees",
  reason: "Bank fee",
  detailsWritten,
  detailsFound: detailsWritten ? null : "kept",
});

const pull: PullResult = { manifest: { entries: [] }, pulled: [], known: 3, notPdf: [] };
const pullEmail: PullEmailResult = { dryRun: false, manifest: { entries: [] }, pulled: [], alreadyIn: 2, problems: [], unfinished: [], parts: new Map(), leftOut: [], leftOutFrom: [], smallPictures: 0, onlySmallPictures: [], besideSmallPictures: [] };
const labelEmail: LabelEmailResult = { dryRun: false, emails: [], created: [], problems: [] };
const context = { date: "2026-11-19", sheetLabel: "the test copy", driveLabel: "the test folder" };

const labels = (markdown: string) => parseSummary(markdown)!.rows.map((r) => [r.label, r.values[0]]);

describe("the reports' Summary on the write path", () => {
  it("ends with Log rows and Refused (filled cell) when the run was logged", () => {
    const reports = [
      buildNoReceiptReport([mark(true)], { ...context, dryRun: false }, LOGGED),
      buildPullReport(pull, { ...context, dryRun: false }, LOGGED),
      buildPullEmailReport(pullEmail, { ...context, label: "To process", query: null }, LOGGED),
      buildLabelEmailReport(labelEmail, context, LOGGED),
    ];
    for (const report of reports) {
      expect(labels(report.toString()).slice(-2)).toEqual([
        ["Log rows", "5"],
        ["Refused (filled cell)", "0"],
      ]);
    }
  });

  it("is unchanged without them: a dry run's rows are as before", () => {
    expect(labels(buildNoReceiptReport([mark(false)], { ...context, dryRun: true }).toString())).toEqual([
      ["Would mark", "1"],
      ["Details already filled, left alone", "1"],
    ]);
    expect(labels(buildPullReport(pull, { ...context, dryRun: true }).toString())).toEqual([
      ["Would pull", "0"],
      ["Entries in the manifest before the run", "3"],
      ["Not a PDF, scan it again", "0"],
    ]);
  });
});

describe("each command's counts in words", () => {
  it("mark-no-receipt", () => {
    expect(noReceiptSummaryLine([mark(true), mark(false)], false)).toBe("Marked 2 rows; 1 kept their Details");
    expect(noReceiptSummaryLine([], true)).toBe("Would mark 0 rows; 0 kept their Details");
  });

  it("pull and pull-email", () => {
    expect(pullSummaryLine(pull, false)).toBe("Pulled 0 new PDFs; 3 already in the manifest");
    expect(pullEmailSummaryLine(pullEmail)).toBe(
      "Pulled 0 PDFs from 0 emails; 2 emails already in the manifest; 0 problems",
    );
  });

  it("label-email", () => {
    expect(labelEmailSummaryLine({ ...labelEmail, dryRun: true })).toBe(
      "Would label 0 emails; 0 already labelled; 0 would be set aside in Needs attention/Unreadable; 0 left alone, still open; 0 problems",
    );
  });

  it("file", () => {
    const none = {
      dryRun: false,
      filed: [],
      finished: [],
      waiting: [],
      cash: [],
      needsYou: [],
      duplicates: [],
      discarded: [],
      problems: [],
      notInTestInbox: null,
    };
    expect(fileSummaryLine(none)).toBe(
      "Filed 0; 0 waiting for the bank; 0 paid in cash; 0 need you; 0 duplicates and 0 discarded left out; 0 problems",
    );
    expect(fileSummaryLine({ ...none, dryRun: true, notInTestInbox: [] })).toBe(
      "Would file 0; 0 waiting for the bank; 0 paid in cash; 0 need you; 0 duplicates and 0 discarded left out; 0 not in the test inbox (production's manifest); 0 problems",
    );
  });

  it("file --summary: the keys kept, personal and onSheet counting the listed scans, and cash (#61a)", () => {
    const need = (kind: NeedsYouItem["kind"]): NeedsYouItem => ({
      kind,
      fileId: "scan-1",
      driveName: "Scan 0001.pdf",
      reading: null,
      candidates: [],
      lines: [],
      message: "",
    });
    const cash = { fileId: "scan-2", driveName: "Scan 0002.pdf", reading: {} as CashItem["reading"] };
    const result = {
      filed: [],
      finished: [],
      waiting: [],
      cash: [cash, cash],
      needsYou: [need("personal-card?"), need("copy?"), need("copy?"), need("error"), need("ambiguous")],
      problems: ["one"],
    };
    expect(fileSummaryJson(result)).toEqual({
      filed: 0,
      waiting: 0,
      onSheet: 2,
      personal: 1,
      cash: 2,
      needsYou: 5,
      errors: 1,
      problems: 1,
    });
  });
});
