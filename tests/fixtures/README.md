# Test fixtures

Everything in this folder is synthetic. Nothing here was copied from a real record: vendor and people names are invented placeholders, amounts and dates are made up, and IBANs start with `DE00`. Don't add a real export, or rows from one.

## `commerzbank-synthetic.csv`

A bank export in the format `src/tools/import-bank-statement/formats/commerzbank.ts` reads, written by hand from that parser and the import tests' assertions: UTF-8 with a byte order mark, CRLF line endings, `;` separators, no quoting, `DD.MM.YYYY` dates and decimal-comma amounts. Keep the byte order mark and the CRLF endings when you edit it.

It has two pending rows, then 23 booked rows between 01.09 and 22.10.2026, newest first. Each case the tests rely on has its own row: card, girocard and foreign-currency payments, a cash withdrawal with its fee, direct debits, Amazon orders by order ID, transfers in and out, card refunds, three identical card fees, and a currency exchange with a stray `;` in its booking text. A new amount there is one digit repeated, so nobody has to ask where it comes from.

Used by `import-commerzbank.test.ts`, `import-report.test.ts` and `import-run.test.ts`.

## `sheet-synthetic.csv`

One tab that holds a year, made up and written by hand from the layout the code defines: the columns `Date`, `Vendor`, `Amount`, `Category`, `Details` and `Receipt`, then 13 unnamed columns, and a month name in `Date` as each section's divider. It runs from January to June.

The rows exist for the tests' cases: an amount in words, refunds, shared invoices that do and don't add up, a receipt filename in `Details`, wrong-year and blank dates, possible duplicates, a receipt that names another vendor or amount, and values outside the six columns. Every amount is a multiple of €1.11. The tests name rows by line number, so a row added in the middle moves the numbers below it.

Used by `fixture-sheet.test.ts` and `migrate-monthly-tabs.test.ts`.

## The rest

`arch-report/`, `claude-route/` and `sandbox-imports/` are small source files written for the test that reads each folder. `sandbox-seed1.sha256` is the hash of the sandbox's own demo output. The three `receipts-inbox-file-*.txt` hold hashes of what `file` did in the made-up worlds of `receipts-inbox-file-worlds.test.ts`, which says how they were recorded.
