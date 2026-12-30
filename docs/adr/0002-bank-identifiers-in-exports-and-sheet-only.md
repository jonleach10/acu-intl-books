---
status: accepted
date: 13.11.2026
---

# Bank identifiers sit in the stored exports and the finance sheet only

Amended on 26.12.2026 by support (#710): there is a third place, the text of a receipt, on the Mac, beside its PDF.

A recheck of a past month compares filled rows with the bank export (#41). So that it can run on any Mac, the app files each bank export, unchanged, into a Bank statements folder in Drive. An export holds IBANs, creditor IDs and mandate references. [ADR 0001](0001-shared-state-lives-in-google.md) said the IBAN scrub runs on anything written to the log or to Drive, and `CLAUDE.md` said the tool never stores bank identifiers. Both rule out a stored export.

We decided that bank identifiers may sit in two places, the stored exports and the finance sheet, and nowhere else but the third place below. This amends ADR 0001.

## Decision

- **Where they may be.** The stored exports in the Bank statements folder, the finance sheet, and since 26.12.2026 the text of a receipt, on the Mac, beside its PDF.
- **Why the text of a receipt** (support's decision, 26.12.2026). The app keeps what it read from a receipt, so that each one is read once on a Mac. Most invoices print the vendor's IBAN, and their texts weren't kept, so every run read them again. The text adds no place an identifier wasn't in: the PDF beside it holds the same one. The folder and its files are readable for this Mac's user only. The text never leaves the Mac: it goes to no file in Drive, no sheet, no log, no report and no AI service. The app deletes neither the PDF nor its text.
- **Where they never are.** The log, reports, the repo, issues, PRs and plans.
- **AI services.** No export is ever sent to an AI service. The app's reader sends a scan to Claude only after the blackout (#48), and every reading is scrubbed before it's stored (#47).
- **The scrub.** The IBAN scrub runs on everything else written to Drive: the tool spreadsheet, the log, Drive properties and any other file the tool writes.
- **The Bank statements folder.** It has the same sharing as the other finance folders, so the finance department can view it. It already sees the finance records.

## Considered options

- **Keep ADR 0001's rule and keep exports out of Drive.** A recheck would need the export on the Mac that imported it, and #41 asks for a recheck that runs on any Mac.
- **Scrub each export before filing it.** The stored file would no longer be the bank's export, and #41 files it unchanged.
- **Keep a receipt's text with the identifiers covered** (#710). A bank reference on the receipt would no longer name its bank line, so such a receipt would get a worse suggestion.
- **Keep only the vendor, the date and the amount found** (#710). Receipts couldn't be judged together any more when a bank line comes in later, and that is what finds the lines.

## Consequences

- ADR 0001's consequence "The IBAN scrub (Q115) runs on anything written to the log or to Drive" now excludes the stored exports and the finance sheet. Its log rule is unchanged: bank identifiers are masked before writing.
- [`CLAUDE.md`](../../CLAUDE.md) follows: the Product line, and the AI-services rule, which names the app's reader as a second route to Claude (#14) once the blackout (#48) is built.
- [`docs/architecture.md`](../architecture.md) invariant 7 follows.
- The Bank statements folder is a new Drive write path: door 1, with #41's build. It needs support's go on its plan.
- Support uploads 2026's exports once, a production write with a dry run and OK first (#41). 2025 is out of scope.
- Today's masking in the importer, `fill-categories` and `gap-export` stays. Nothing in the code changes with this ADR.
