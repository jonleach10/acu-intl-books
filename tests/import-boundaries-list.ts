// The imports across a boundary that tests/import-boundaries.test.ts allows, each with its reason.
//
// Adding one: write `"<from> → <to>": "<why>"`, with ` (types)` after <to> when every import in it is
// `import type`, and say why in the PR. Removing one: take it off when the import goes; the test fails until
// you do. So the list only shrinks unless someone decides otherwise.

/** The reason of every import already there when the graph was frozen. B2 takes them off as it moves the hubs. */
export const FROZEN = "Already there when the graph was frozen, 21.11.2026";

/** real-ports.ts puts the real ports together, so it is the one shared file that may import a tool. */
const COMPOSITION_ROOT = "real-ports.ts puts the real ports together: the one shared file that may import a tool";

/** An import in a PR that was open when the graph was frozen and merged after it. B2 takes them off with FROZEN's. */
const OPEN_AT_FREEZE = (pr: string): string =>
  `In ${pr}, open when the graph was frozen and merged after it, 21.11.2026`;

/**
 * An import on a branch built before the graph was frozen, with no PR open yet, and merged after it. Each sits in
 * a folder pair already listed. B2 takes them off with FROZEN's.
 */
const BUILT_BEFORE_FREEZE = (ticket: string): string =>
  `On ${ticket}'s branch, built before the graph was frozen and merged after it, in a folder pair already listed, 21.11.2026`;

export const ALLOWED_EDGES: Record<string, string> = {
  // L3: the app reaches a tool only through these run-step modules.
  "src/app/server/import-preview.ts → src/tools/import-bank-statement/keep-export.ts":
    "The preview of a file with nothing new says whether it is kept already as the step that keeps it does, by isKept, which only reads (#551)",
  "src/app/server/import-run.ts → src/tools/import-bank-statement/keep-export.ts":
    "The import's first step keeps the bank's file in Drive with keepExport, under the importer's own change key and masked name (#551)",
  "src/app/server/line-bookings.ts → src/tools/import-bank-statement/kept-exports.ts":
    "The rule offer goes by the bank's own text of a payment, which the importer's module reads back from the exports it keeps; this one only reads, and holds none on the Mac's disk (#67)",
  "src/app/server/import-preview.ts → src/tools/import-bank-statement/run.ts":
    "The Bank Import screen's preview is the import's own dry run, by previewImport, which can't write: a second reading of the file would drift from it (#54)",
  "src/app/server/import-run.ts → src/tools/import-bank-statement/run.ts":
    "The run that imports the bank's file is the importer itself, by importFromApp, so there is one way to add rows and their record (#547)",
  "src/app/server/finish-import-run.ts → src/tools/import-bank-statement/finish-import.ts":
    "The run that finishes a stopped import adds the record lines with the importer's own code, so their form can't drift (#585)",
  "src/app/server/finish-import-run.ts → src/tools/import-bank-statement/keep-export.ts":
    "The run that finishes a stopped import looks for its file in the folder the import keeps files in, by filesKept, which only reads (#585)",
  "src/app/server/finish-import-run.ts → src/tools/import-bank-statement/run.ts":
    "The run that finishes a stopped import names the import record's tab as the importer does, so the log has its lines as one row (#585)",
  "src/app/server/import-run.ts → src/tools/receipts-inbox/no-receipt.ts":
    "The import's last step marks rows that need no receipt with markNoReceiptTab, as the app's own run for it does (#547)",
  "src/app/server/import-cash-lines.ts → src/tools/receipts-inbox/cash.ts":
    "The import's step for cash withdrawals adds their Cash lines with the module that writes every other one, so the two can't differ (#65)",
  "src/app/server/cash-lines.ts → src/tools/receipts-inbox/cash.ts (types)":
    "What the import's step and the Cash page's card go by is read once, in the form that module takes it (#65)",
  "src/app/server/cash-waiting.ts → src/tools/receipts-inbox/cash.ts":
    "The admin's click that adds cash withdrawals writes their Cash lines with the module that the import's step writes them with (#65)",
  "src/app/server/items.ts → src/tools/receipts-inbox/no-receipt.ts":
    "The needs-attention list says the run Mark rows that need no receipt fills N/A on exactly the lines its own planner marks (#466)",
  "src/app/server/month-lines.ts → src/tools/amazon-receipts/sheet-rows.ts":
    "A month's bank lines tell which Drive file a receipt is exactly as the tools do, by receiptFileId (#481)",
  "src/app/server/month-status.ts → src/tools/gap-export/export.ts":
    "Month status counts a missing receipt exactly as the gap export does (#57, Q5); B3 replaces it with a tally in cents",
  "src/app/server/amazon-addresses.ts → src/tools/amazon-receipts/amazon/errors.ts":
    "Amazon's errors come into a run without their text, and a session error keeps its class and kind for the Amazon step (#510)",
  "src/app/server/file-receipt.ts → src/tools/receipts-inbox/by-hand.ts":
    "The admin's click that files a receipt, and what it would do, are planned, checked and written by the module a run files with, so the next run finds nothing left to do (#61)",
  "src/app/server/cash-receipt.ts → src/tools/receipts-inbox/cash.ts":
    "The click that files a receipt on the Cash tab, and what it would do, are planned, checked and written by the module that writes every Cash line (#65)",
  "src/app/server/forms.ts → src/tools/receipts-inbox/records.ts":
    "A Missing Receipt Form's card, its PDF and the click that files one are planned, checked and written by the module that writes a form as the command line does (#74)",
  "src/app/server/forms.ts → src/tools/receipts-inbox/form-bookings.ts":
    "A form goes by the bank's kept exports, which the receipts inbox reads already; this one only reads (#74)",
  "src/app/server/receipts.ts → src/tools/receipts-inbox/receipt-look.ts":
    "A receipt's page is worked out by the modules a run reads receipts with, so the two give one answer; this one only reads (#602)",
  "src/app/server/receipt-page.ts → src/tools/receipts-inbox/receipt-look.ts":
    "The page's words are made from what the look gives, in its own types (#602)",
  "src/app/server/receipts-run.ts → src/tools/receipts-inbox/bring-in.ts":
    "The run that brings in receipts is the receipts inbox's own functions put in one run, and this is its one way to them (#59)",
  "src/app/server/start.ts → src/tools/receipts-inbox/scan-disk.ts":
    "The app keeps the receipts' PDFs on this Mac in the scan store's own way, closed to other users (#602)",
  "src/app/server/start.ts → src/tools/receipts-inbox/signature-file.ts":
    "The launch gives the app the signature's picture by its path, as it gives it the scans' disk (#74)",
  "src/app/server/runs.ts → src/tools/amazon-receipts/amazon/errors.ts":
    "A run's Amazon step tells a sign-out by AmazonSessionError (#69)",
  "src/app/server/runs.ts → src/tools/receipts-inbox/no-receipt.ts":
    "The app's run kind Mark rows that need no receipt is markNoReceiptTab, one step per month tab (#53)",

  // shared/ imports a tool.
  "src/shared/real-ports.ts → src/tools/amazon-receipts/amazon-port.ts": COMPOSITION_ROOT,
  "src/shared/real-ports.ts → src/tools/receipts-inbox/merge.ts": COMPOSITION_ROOT,
  "src/shared/real-ports.ts → src/tools/receipts-inbox/print.ts": COMPOSITION_ROOT,
  "src/shared/version.ts → package.json":
    "The tool's version is package.json's, for the log's Version column (#52 §4); JSON, so it loads no code",
  "src/shared/amazon/live-window.ts → src/tools/amazon-receipts/amazon/pages.ts": FROZEN,
  "src/shared/amazon/session.ts → src/tools/amazon-receipts/amazon/pages.ts": FROZEN,
  "src/shared/cash-book/read.ts → src/tools/amazon-receipts/sheet-rows.ts": FROZEN,
  "src/shared/files-to.ts → src/tools/receipts-inbox/rows.ts (types)": OPEN_AT_FREEZE("PR 135 (#61)"),
  "src/shared/no-row/join.ts → src/tools/receipts-inbox/manifest.ts": FROZEN,
  "src/shared/no-row/rows.ts → src/tools/import-bank-statement/aliases.ts (types)": FROZEN,
  "src/shared/no-row/rows.ts → src/tools/receipts-inbox/match.ts": FROZEN,
  "src/shared/no-row/rows.ts → src/tools/receipts-inbox/rows.ts": FROZEN,
  "src/shared/ports.ts → src/tools/amazon-receipts/run.ts (types)": FROZEN,
  "src/shared/problem-report/report.ts → src/tools/amazon-receipts/amazon/pages.ts (types)":
    OPEN_AT_FREEZE("PR 137 (#77)"),
  "src/shared/reading/apply.ts → src/tools/receipts-inbox/manifest.ts": OPEN_AT_FREEZE("PR 132 (#48)"),
  "src/shared/reading/correct/doubt.ts → src/tools/receipts-inbox/match.ts (types)": FROZEN,
  "src/shared/reading/correct/form.ts → src/tools/receipts-inbox/manifest.ts (types)": FROZEN,
  "src/shared/reading/correct/refit.ts → src/tools/import-bank-statement/aliases.ts (types)": FROZEN,
  "src/shared/reading/correct/refit.ts → src/tools/receipts-inbox/manifest.ts (types)": FROZEN,
  "src/shared/reading/correct/refit.ts → src/tools/receipts-inbox/match.ts": FROZEN,
  "src/shared/reading/free/judge.ts → src/tools/import-bank-statement/aliases.ts (types)": FROZEN,
  "src/shared/reading/free/judge.ts → src/tools/receipts-inbox/match.ts": FROZEN,
  "src/shared/reading/free/parse.ts → src/tools/import-bank-statement/aliases.ts (types)": FROZEN,
  "src/shared/reading/free/reading.ts → src/tools/receipts-inbox/manifest.ts (types)": FROZEN,
  "src/shared/reading/ports.ts → src/tools/receipts-inbox/manifest.ts (types)": OPEN_AT_FREEZE("PR 132 (#48)"),
  "src/shared/reading/read-scans.ts → src/tools/receipts-inbox/manifest.ts (types)": OPEN_AT_FREEZE("PR 132 (#48)"),
  "src/shared/rules/import.ts → src/tools/import-bank-statement/aliases.ts": FROZEN,
  "src/shared/rules/match.ts → src/tools/fill-categories/plan.ts": FROZEN,
  "src/shared/rules/match.ts → src/tools/import-bank-statement/aliases.ts": FROZEN,
  "src/shared/rules/match.ts → src/tools/import-bank-statement/bank-format.ts (types)": FROZEN,
  "src/shared/rules/read.ts → src/tools/import-bank-statement/aliases.ts": FROZEN,
  "src/shared/settings.ts → src/tools/import-bank-statement/bank-format.ts": FROZEN,

  // A tool imports another tool.
  "src/tools/amazon-receipts/run.ts → src/tools/receipts-inbox/merge.ts": FROZEN,
  "src/tools/amazon-receipts/sheet-writes.ts → src/tools/migrate-monthly-tabs/issues.ts": FROZEN,
  "src/tools/cash-balance/balance.ts → src/tools/receipts-inbox/manifest.ts": FROZEN,
  "src/tools/cash-balance/run.ts → src/tools/receipts-inbox/manifest.ts (types)": FROZEN,
  "src/tools/duplicate-scan/run.ts → src/tools/cash-balance/balance.ts": FROZEN,
  "src/tools/duplicate-scan/run.ts → src/tools/receipts-inbox/manifest.ts (types)": FROZEN,
  "src/tools/duplicate-scan/scan.ts → src/tools/amazon-receipts/naming.ts": FROZEN,
  "src/tools/duplicate-scan/scan.ts → src/tools/receipts-inbox/manifest.ts": FROZEN,
  "src/tools/duplicate-scan/scan.ts → src/tools/receipts-inbox/match.ts": FROZEN,
  "src/tools/fill-categories/plan.ts → src/tools/import-bank-statement/aliases.ts": FROZEN,
  "src/tools/fill-categories/plan.ts → src/tools/import-bank-statement/bank-format.ts (types)": FROZEN,
  "src/tools/fill-categories/plan.ts → src/tools/import-bank-statement/entries.ts": FROZEN,
  "src/tools/fill-categories/run.ts → src/tools/import-bank-statement/aliases.ts (types)": FROZEN,
  "src/tools/fill-categories/run.ts → src/tools/import-bank-statement/bank-format.ts": FROZEN,
  "src/tools/ledger-copy/plan.ts → src/tools/import-bank-statement/ledger.ts":
    "The one-time copy of the import records reads and starts a record with the import's own reader, header and first rows, so the new one has the format every import expects (#609)",
  "src/tools/receipts-inbox/auto-file.ts → src/tools/import-bank-statement/aliases.ts (types)":
    BUILT_BEFORE_FREEZE("#61a"),
  "src/tools/receipts-inbox/auto-file.ts → src/tools/import-bank-statement/bank-format.ts (types)":
    BUILT_BEFORE_FREEZE("#61a"),
  "src/tools/receipts-inbox/auto-file.ts → src/tools/import-bank-statement/ledger.ts (types)":
    BUILT_BEFORE_FREEZE("#61a"),
  "src/tools/receipts-inbox/by-hand.ts → src/tools/amazon-receipts/upload.ts":
    "A click makes the month's folder under the run lock with the finder run.ts files with, in a folder pair already listed (#61)",
  "src/tools/receipts-inbox/cash.ts → src/tools/amazon-receipts/naming.ts":
    "A cash receipt gets a number after its name by the rule run.ts files with, in a folder pair already listed (#65)",
  "src/tools/receipts-inbox/cash.ts → src/tools/amazon-receipts/sheet-writes.ts":
    "A Cash line's chip has the address run.ts gives a bank line's, in a folder pair already listed (#65)",
  "src/tools/receipts-inbox/cash.ts → src/tools/amazon-receipts/upload.ts":
    "A cash receipt's month folder is found by the finder run.ts files with, in a folder pair already listed (#65)",
  "src/tools/receipts-inbox/inboxes.ts → src/tools/amazon-receipts/upload.ts":
    "pull.ts's import of findFolderPath, moved to the one place that finds an inbox for pull, pull-email and file (#402)",
  "src/tools/receipts-inbox/match.ts → src/tools/import-bank-statement/aliases.ts": FROZEN,
  "src/tools/receipts-inbox/move-out.ts → src/tools/amazon-receipts/upload.ts": BUILT_BEFORE_FREEZE("#61a"),
  "src/tools/receipts-inbox/move-out.ts → src/tools/tidy-duplicates/run.ts": BUILT_BEFORE_FREEZE("#61a"),
  "src/tools/receipts-inbox/pull-email.ts → src/tools/amazon-receipts/upload.ts": FROZEN,
  "src/tools/receipts-inbox/purchased.ts → src/tools/import-bank-statement/bank-format.ts (types)":
    BUILT_BEFORE_FREEZE("#61a"),
  "src/tools/receipts-inbox/purchased.ts → src/tools/import-bank-statement/ledger.ts (types)":
    BUILT_BEFORE_FREEZE("#61a"),
  "src/tools/receipts-inbox/receipt-look.ts → src/tools/amazon-receipts/upload.ts":
    "An Amazon invoice is told by the tag its own upload puts on it, in a folder pair already listed (#602)",
  "src/tools/receipts-inbox/receipt-look.ts → src/tools/import-bank-statement/kept-exports.ts":
    "A receipt's page looks for its line by the bank's kept exports as a run does, or the two would differ (#602)",
  "src/tools/receipts-inbox/record.ts → src/tools/amazon-receipts/naming.ts": FROZEN,
  "src/tools/receipts-inbox/record.ts → src/tools/amazon-receipts/upload.ts": FROZEN,
  "src/tools/receipts-inbox/records.ts → src/tools/amazon-receipts/naming.ts":
    "A form gets a number after its name by the rule run.ts files with, in a folder pair already listed (#74)",
  "src/tools/receipts-inbox/records.ts → src/tools/amazon-receipts/sheet-writes.ts":
    "A form's chip and its words in Details are written by the function run.ts writes them with, so the two can't differ (#74)",
  "src/tools/receipts-inbox/records.ts → src/tools/amazon-receipts/upload.ts":
    "A form's month folder is found by the finder run.ts files with, in a folder pair already listed (#74)",
  "src/tools/receipts-inbox/rows.ts → src/tools/amazon-receipts/sheet-rows.ts": FROZEN,
  "src/tools/receipts-inbox/run.ts → src/tools/amazon-receipts/naming.ts": FROZEN,
  "src/tools/receipts-inbox/run.ts → src/tools/amazon-receipts/sheet-rows.ts": FROZEN,
  "src/tools/receipts-inbox/run.ts → src/tools/amazon-receipts/sheet-writes.ts": FROZEN,
  "src/tools/receipts-inbox/run.ts → src/tools/amazon-receipts/upload.ts": FROZEN,
  "src/tools/receipts-inbox/run.ts → src/tools/import-bank-statement/aliases.ts (types)": FROZEN,
  "src/tools/receipts-inbox/run.ts → src/tools/import-bank-statement/ledger.ts": BUILT_BEFORE_FREEZE("#61a"),
  "src/tools/receipts-inbox/form-bookings.ts → src/tools/import-bank-statement/kept-exports.ts":
    "A form's Paid by and the bank's own words come from the bank's kept exports, as a receipt's page takes them (#74)",
  "src/tools/receipts-inbox/bring-in.ts → src/tools/import-bank-statement/kept-exports.ts":
    "The run that brings in receipts looks for their lines by the bank's kept exports, as a receipt's page does (#59)",
  "src/tools/receipts-inbox/bank-side.ts → src/tools/import-bank-statement/kept-exports.ts":
    "What the bank said of a payment, as the reader of its kept exports gives it, for looking for its receipt (#603)",
  "src/tools/receipts-inbox/known-receipts.ts → src/tools/import-bank-statement/kept-exports.ts (types)":
    "The port of that reader, which the caller builds (#603)",
  "src/tools/receipts-inbox/sheet-lines.ts → src/tools/import-bank-statement/ledger.ts":
    "When a card was used is in the import record only, read with run.ts's own reader, in a folder pair already listed (#603)",
  "src/tools/receipts-inbox/split.ts → src/tools/amazon-receipts/upload.ts": FROZEN,
  "src/tools/receipts-inbox/ties.ts → src/tools/amazon-receipts/naming.ts": BUILT_BEFORE_FREEZE("#61a"),
  "src/tools/receipts-inbox/ties.ts → src/tools/import-bank-statement/aliases.ts (types)": BUILT_BEFORE_FREEZE("#61a"),
  "src/tools/receipts-inbox/ties.ts → src/tools/import-bank-statement/bank-format.ts (types)":
    BUILT_BEFORE_FREEZE("#61a"),
  "src/tools/tidy-duplicates/plan.ts → src/tools/duplicate-scan/scan.ts (types)": FROZEN,
  "src/tools/tidy-duplicates/run.ts → src/tools/amazon-receipts/upload.ts": FROZEN,
  "src/tools/tidy-duplicates/run.ts → src/tools/duplicate-scan/scan.ts": FROZEN,
  "src/tools/tidy-duplicates/run.ts → src/tools/receipts-inbox/manifest.ts (types)": FROZEN,
  "src/tools/tool-setup/rules.ts → src/tools/import-bank-statement/aliases.ts":
    "--import-rules reads the alias file, once, with the parser the import reads it with (#538)",
};

/** Today's folder cycles among the tools alone. The target is none. */
export const FROZEN_TOOL_CYCLES: string[][] = [
  [
    "tools/amazon-receipts",
    "tools/cash-balance",
    "tools/duplicate-scan",
    "tools/receipts-inbox",
    "tools/tidy-duplicates",
  ],
];

/**
 * Today's folder cycles among the tools, `shared` and `domain`: one group, since `shared` imports tools that
 * import `shared`, which ties four more folders in. The target is none.
 */
export const FROZEN_CYCLES: string[][] = [
  [
    "shared",
    "tools/amazon-receipts",
    "tools/cash-balance",
    "tools/duplicate-scan",
    "tools/fill-categories",
    "tools/import-bank-statement",
    "tools/migrate-monthly-tabs",
    "tools/receipts-inbox",
    "tools/tidy-duplicates",
  ],
];
