// The tidy-duplicates report text. Pure: a plan and the outcome of each move in, Markdown out.

import { APP_NAME } from "../../shared/app-name";
import { MarkdownReport } from "../../shared/report";
import type { SkipReason, TidyPlan } from "./plan";

export interface MoveOutcome {
  fileId: string;
  status: "moved" | "would-move" | "failed";
  error?: string;
  /** The name used in the Duplicates folder, when it had to be marked " (2)" and so on. */
  movedAs?: string;
}

export interface ReportHeader {
  today: string;
  sheetLabel: string;
  driveLabel: string;
  dryRun: boolean;
  /** Folder names from the shared drive root to the folder that receives the copies. */
  targetPath: readonly string[];
  /** The log's `Log rows` and `Refused (filled cell)`, on a logged run only: the end of the Summary. */
  logRows?: readonly [string, number][];
}

const SKIP_TEXT: Record<SkipReason, string> = {
  "no-linked-copy": "no copy is linked, so there is nothing to keep",
  "several-linked-copies": "two or more copies are linked",
};

export function buildReport(plan: TidyPlan, outcomes: readonly MoveOutcome[], h: ReportHeader): MarkdownReport {
  const byId = new Map(outcomes.map((o) => [o.fileId, o]));
  const failed = outcomes.filter((o) => o.status === "failed").length;
  const verb = h.dryRun ? "Dry run: nothing was moved." : "Copies were moved, never deleted.";
  const report = new MarkdownReport()
    .heading(1, `${APP_NAME}: Tidy duplicates`)
    .paragraph(
      `${h.today}. Sheet: ${h.sheetLabel}. Drive: ${h.driveLabel}. ${verb} Target folder: ${h.targetPath.join(" / ")}.`,
    );

  const done = outcomes.filter((o) => o.status === (h.dryRun ? "would-move" : "moved")).length;
  report
    .heading(2, "Summary")
    .table(
      ["Item", "Count"],
      [
        [h.dryRun ? "Would move" : "Moved", done],
        ["Failed", failed],
        ["Groups skipped", plan.skipped.length],
        ["Spare copies", plan.spares.length],
        ...(h.logRows ?? []),
      ],
    );

  report
    .heading(2, h.dryRun ? "Would move" : "Moved")
    .paragraph(
      plan.moves.length === 0
        ? "None."
        : `${plan.moves.length} unlinked copies of a file that exactly one row points at. Same checksum, so same content.${failed > 0 ? ` ${failed} failed.` : ""}`,
    );
  report.table(
    ["Folder", "Name", "Copy kept", "Result"],
    plan.moves.map((m) => {
      const o = byId.get(m.fileId);
      const as = o?.movedAs ? ` as ${o.movedAs}` : "";
      const result =
        o === undefined
          ? "not run"
          : o.status === "failed"
            ? `failed: ${o.error ?? "unknown error"}`
            : o.status === "moved"
              ? `moved${as}`
              : `would move${as}`;
      return [m.folder, m.name, `${m.keptFolder} / ${m.keptName}`, result];
    }),
  );

  report
    .heading(2, "Groups skipped")
    .paragraph(plan.skipped.length === 0 ? "None." : "Same-content groups left alone. Decide these by hand.");
  for (const g of plan.skipped) {
    report.paragraph(`${SKIP_TEXT[g.reason]}:`);
    report.table(
      ["Folder", "Name", "Linked"],
      g.copies.map((c) => [c.folder, c.name, c.linked ? "yes" : "no"]),
    );
  }

  report
    .heading(2, "Spare copies")
    .paragraph(
      plan.spares.length === 0
        ? "None."
        : "Not moved. These share an amount and date with a row that holds another receipt, but their content is not known to be the same. Decide each by hand.",
    );
  report.table(
    ["Folder", "Name", "Row it might belong to"],
    plan.spares.map((u) => [
      u.folder,
      u.name,
      u.guesses.map((g) => `${g.tab} row ${g.row} (Receipt holds ${g.otherFile ?? "another file"})`).join("; "),
    ]),
  );
  return report;
}
