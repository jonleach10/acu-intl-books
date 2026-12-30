// The sandbox's run of the local app through Seam 1: the server built from the run's
// fake ports, sent requests in-process as the admin's browser sends them. No socket, no browser. The screens
// themselves aren't built here; the screenshot stage covers them (docs/sandbox.md, Stage 2).
//
// The app's steps, one file per feature in app-steps/ (app.ts holds what they share), in run.ts's order. A new
// feature adds its file and one line here.

export { type AppSeamRun, driveApp, linesMatchMonths, listMatchesTiles, tilesAddUp } from "./app-steps/months"; // Step 11: the months screen's data.
export { type AppRunSeam, driveAppRun } from "./app-steps/runs"; // Step 12: a writing run under the run lock.
export { type AppItemsSeam, driveAppItems } from "./app-steps/items"; // Step 12 too: labelling, dismissing and reopening an item.
export { type AppUndoSeam, driveAppUndo } from "./app-steps/undo"; // Step 12 too: undoing a run and a filing, on a copy.
export { type AppImportSeam, driveAppImport } from "./app-steps/import"; // Step 12 too: importing the next bank file, on a copy.
export { type AppCashLinesSeam, driveAppCashLines } from "./app-steps/cash-lines"; // Step 12 too: an import whose withdrawal and card fee go on the Cash tab, on a copy.
export { type AppLinesSeam, driveAppLines } from "./app-steps/lines"; // Step 12 too: setting a bank line's Category, on a copy.
export { type AppRulesSeam, driveAppRules } from "./app-steps/rules"; // Step 12 too: adding a vendor rule and undoing it, on a copy.
export { driveLedgerCopy, type LedgerCopySeam } from "./app-steps/ledger-copy"; // Step 12 too: one import record for two years, on a copy.
export { type AppFinishImportSeam, driveAppFinishImport } from "./app-steps/finish-import"; // Step 12 too: finishing an import that stopped, on copies.
export { type AppReportSeam, driveAppReport } from "./app-steps/report"; // Step 12 too: a problem report and Send Again, on a copy.
export { type AppReceiptsSeam, driveAppReceipts } from "./app-steps/receipts"; // Step 12 too: filing two receipts and undoing one, on a copy.
export { type AppBringInSeam, driveAppBringIn } from "./app-steps/bring-in"; // Step 12 too: bringing in receipts, on a copy from before step 6.
export { type AppFormsSeam, driveAppForms } from "./app-steps/forms"; // Step 12 too: Missing Receipt Forms prepared, previewed, filed and undone, on a copy.
export { type AppCashSeam, driveAppCash } from "./app-steps/cash"; // Step 12 too: filing two cash receipts and undoing one, on a copy.
export { type AppAmazonSeam, driveAppAmazon } from "./app-steps/amazon"; // Step 13: the Amazon sign-in.
