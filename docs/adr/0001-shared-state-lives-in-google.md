---
status: accepted
date: 12.11.2026
---

# The tool's shared state lives in the program's Google account

Amended by [ADR 0002](0002-bank-identifiers-in-exports-and-sheet-only.md): bank identifiers may sit in the stored bank exports, the finance sheet and a receipt's text on the Mac, so the IBAN scrub covers everything else.

The v1 tool (map #2) runs on the admin's Mac, and support's CLI runs on another. Today its state is spread over the finance sheet (the hidden `Import ledger`, Sync's B1 cell), a manifest file on support's disk and a git-ignored alias file. Issue #10 asked where each piece lives in v1, so that the admin can see and fix what matters, it survives a reinstall or a handover, and other programs can use it later.

We decided that everything that must survive a reinstall or a handover lives in the program's Google account, and a Mac keeps only secrets and caches it can rebuild. The finance sheet holds financial records only, because it will be handed to other departments: no tool state there, hidden or visible.

## Decision

- **Finance sheet.** Month tabs, Cash and Reimbursements. `Reimbursements` stays because it records money owed.
- **Tool folder.** A folder in the program's Drive, apart from the finance sheet's and the receipts' folders, shared only with the admin and support. It holds one tool spreadsheet and the yearly logs. The admin sees it through the app and may open it to check or fix something.
- **Tool spreadsheet.** Needs-attention items, the run lock, vendor rules (Vendors, Credits and Tags tabs), a Settings tab, and the `Import ledger`, moved there at the v1 cutover.
- **Needs-attention items.** Stored as items only: Key, Added, What, Where, Resolved, and Dismissed with a reason. A dismissed recheck proposal comes back only if its row changes. A line is never deleted, and a person's edits are kept. Month counts are worked out live from the finance sheet, never stored.
- **Log (#7).** One spreadsheet per year in the Tool folder, one row per change: time, run, who, why, tab, row, column, old and new value; for files and labels, what moved where. Bank identifiers are masked before writing. It's the audit trail.
- **Vendor rules.** Edited through the app. Support's CLI reads the same tabs. The alias file retires after a one-time import.
- **Settings.** The finance sheet, Drive folder names and templates, bank format, currency, categories, personal cards and the match window. This amends #9: config moves from the Mac's data folder to the Settings tab.
- **Scan decisions.** The folder a scan sits in, plus small public Drive `properties` on the scan's own file for what the folder doesn't encode (parts, no-receipt marks, confirmed matches not yet filed). Anything waiting on the admin is a needs-attention item.
- **Manifest.** A cache on each Mac, rebuilt from Drive and the sheet when missing or stale. Readings are cached and redone only for scans not yet filed.
- **Secrets.** The Google token (mode 0600) and the Amazon profile stay as files in the app's data folder on each Mac, never in Google. A reinstall or a new Mac means signing in again.
- **What a Mac stores.** The tool spreadsheet's ID, the secrets and the cache. An installer's first run is: sign in to Google and Amazon, then pick the tool spreadsheet from Drive.
- **Test copy.** Its own Tool folder, tool spreadsheet and logs. `--production` picks both production spreadsheets, and the CLI's config keeps the two tool spreadsheet IDs.

### The run lock

One writing run at a time (#7), across support's CLI and the app on different Macs. The lock is a record in the tool spreadsheet:

1. A writing run reads the record.
2. If it's free or stale, the run writes its run ID, who started it and the time.
3. It waits about 2 seconds and reads the record back. If its ID is still there, it holds the lock. Otherwise it's refused, and the refusal names who holds the lock and since when.
4. It updates the time every minute. The record is stale after 10 minutes without an update.
5. It clears the record at the end.

Read-only runs never take the lock. This replaces Sync's B1 cell and its 60-minute reset.

## Considered options

- **A local database on the Mac.** Lost with the Mac, invisible to the admin, and a handover would have to copy it.
- **A hosted database.** Needs a budget and an account outside the organisation's Workspace (#6).
- **Tool state in the finance sheet, hidden or visible.** The sheet goes to other departments, and hidden data could confuse them or break their process if found.
- **The log as a hidden tab or as JSON files.** A hidden tab would slow the finance sheet, and the admin can't read or filter JSON.
- **Secrets in the Keychain.** Node has no built-in access, prompts are likely on a managed Mac, and the Amazon profile is a folder.
- **The manifest as a Scans tab.** A migration of every entry, Sheets write limits, a tab people could break, and a change to Sync, for data only support reads.

## Consequences

- A `ScanStore` port, so the tools stop hard-coding the manifest's production path. The file sits behind it, and its format doesn't change.
- A path that rebuilds the cache from Drive and the sheet.
- New scan decision fields use public `properties`, not `appProperties`, so a later program's own OAuth client can read them. The three existing `appProperties` stay until there's a reason to move them.
- The IBAN scrub (Q115) runs on anything written to the log or to Drive.
- One-way doors: the Tool folder, the tool spreadsheet, the log and the moved ledger are door 1. The cache's rebuild path and Drive properties as stored state touch door 5. Each needs support's go on its build plan.
- At the v1 cutover the `Import ledger` is copied with its fingerprint format unchanged (door 3 untouched), and row counts must match before support deletes the old hidden tab by hand. Support also deletes the Sync tab by hand. Tools never delete.
- Sync's use of the manifest is untouched until Sync retires.
- `docs/architecture.md` §2 describes today's code until this is built.
