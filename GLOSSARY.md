# ACU Int'l Books

The finance records of one program: every charge on its bank account, the receipt that backs it, and the work that keeps both complete month by month.

## Language

### People

**Admin**:
The person at a program who uses the app: adds the purchases, runs the month and decides the odd cases.
_Avoid_: finance lead, user

**Finance contact**:
The person in one of the organisation's departments who reviews a program's finished finance sheet.
_Avoid_: reviewer

**Support**:
The person who sets up and maintains the tool, and whom the admin calls when stuck.
_Avoid_: developer, operator

These names date from 13.11.2026. Tickets closed before then use the old ones: there "finance contact" means the admin and "admin" means support.

### Programs and money

**Program**:
A part of the organisation with its own bank account, finance records and admin.
_Avoid_: site, location, group

**Reimbursable charge**:
A charge on a program's account made for another program, a group or a person, who owes that amount back to the program.
_Avoid_: program charge, to-be-repaid item, highlighted item

### Receipts

**Receipt**:
A vendor's own document for a payment: a till receipt or an invoice.
_Avoid_: using it for a document the program made itself

**Labelled record**:
A stand-in document made by the program for a payment with no vendor document, plainly labelled as made by the program and not by the vendor. Its kinds are the cash payment record, the program's own invoice (made from its set invoice template) and the order record.
_Avoid_: a bare "invoice" for one of these, replacement receipt

**Auto-file**:
A receipt filed by the tool because exactly one open row fits it by the rule: the exact amount, a booking in its date window, and, for an invoice or a transfer, the vendor agreeing; between rows of its vendor, the bank's purchase date or twins may choose. Cash and personal-card receipts never auto-file.
_Avoid_: auto-match

**Loose receipt**:
A receipt in the program's folders that is on no bank line yet. A month's page shows it beside the month's bank lines.
_Avoid_: orphan receipt, unmatched receipt, slip (the shape it has on the page)

**Set aside**:
What becomes of a receipt that belongs on no bank line: its file leaves the inbox for a folder of its own, with the reason on it, and no run brings it back. The reasons are Not a Receipt, The Program Didn't Pay and A Copy. Nothing is deleted, and Undo takes it back.
_Avoid_: discard, delete, reject, dismiss (which is for an item)

**Free reading**:
Finding the bank line a receipt belongs to from the receipt's own text, on the admin's Mac, with nothing sent anywhere. The line and the text give the vendor, the total and the date. It files nothing: the admin confirms.
_Avoid_: OCR (which only gives the text), parsing, auto-read

**Suggested line**:
The one bank line that free reading shows as a receipt's own: enough of the line's amount, date, vendor, minute and reference number stands in the text, no other line fits as well, and nothing on the receipt speaks against it, such as another total. A line that has its receipt already is never suggested: the receipt may be a copy.
_Avoid_: match, guess, sure

**Sure**:
Said of a free reading of a purchase by card that the bank confirms: exactly one bank line has its vendor, its total and, as the day it was bought, its date, and nothing on the receipt speaks against them. An invoice with no word for a card is never sure, nor is a transfer. A sure reading needs nobody else to read the receipt. It isn't a filing. The rule is so strict that hardly any receipt meets it, so the suggested line takes its place.
_Avoid_: confident, certain, matched

### Work

**Needs-attention item**:
One thing waiting on the admin's decision, such as an ambiguous match, an unknown charge, unaccounted cash, a possible duplicate, a correction proposed by a recheck, or a receipt waiting too long for its bank row.
_Avoid_: needs you (except as a month status or the screen's counts), problem, issue

**Bank line**:
One row of a month tab: one payment in or out of the program's bank account. The months screen counts bank lines.
_Avoid_: transaction, entry

**Finance sheet**:
The spreadsheet that holds one year of a program's finance records: its month tabs and its Cash tab. There is one a year. A bank line is in the sheet of its booking date's year.
_Avoid_: the spreadsheet, the workbook

**Finished year**:
A year that is over and has a day under Finished on in the list of finance sheets, because nothing in it is open any more. The app shows its months for reading and changes nothing in its finance sheet, but in a month that is open for changes. It asks for nothing, and no count has it.
_Avoid_: closed year, archived year, locked year

**Open for changes**:
Said of the one month of a finished year that the admin has opened, to correct a line in it. It stays so until somebody closes it, on either Mac. Runs and imports don't reach it.
_Avoid_: reopened, unlocked, editable

**Cash carried over**:
Cash withdrawn in one year and still not spent when that year is finished. It's the first line of the next year's Cash tab, with Details `CASH CARRIED OVER`.
_Avoid_: opening balance, leftover cash

**Import record**:
The list of bank lines already imported, so that none comes in twice. Today it's the hidden `Import ledger` tab in the finance sheet. When the app goes live, it moves to the tool spreadsheet, as one list for every year.
_Avoid_: ledger (except for the tab's name), history

**Unaccounted cash**:
Cash withdrawn from the program's account that no cash payment or card fee on the Cash tab accounts for yet. Each cash payment uses up the oldest cash withdrawn first, so unaccounted cash belongs to the withdrawal whose cash is left, in that withdrawal's month. Cash withdrawn at a month's end and spent early in the next month leaves neither month with any.
_Avoid_: missing cash, cash difference, petty cash gap

**Card fee**:
What the bank charges for a cash withdrawal. The bank gives it and the cash as one amount, so the Cash tab has a line of its own for it, with Details `CARD FEE`. It isn't cash, and it needs no receipt.
_Avoid_: ATM fee, withdrawal charge

**Month status**:
Where a month stands: Done, Waiting or Needs You. Done when no bank line or other gap is open; Waiting when the only open things are waiting, such as a receipt still within its wait after booking; Needs You when anything needs the admin. A receipt with no bank line stops counting once it is more than 60 days old. The word is always shown.
_Avoid_: closed, complete

**Needs-attention list**:
The needs-attention items of a program, each kept until it is resolved or labelled (for example "ask someone").
_Avoid_: to-do list, inbox

**Label**:
A short note the admin puts on an open needs-attention item, such as "Ask Someone", chosen from the list in Settings. It says who or what the item waits for. The item stays open and still counts.
_Avoid_: tag (a Tag is a column in the finance sheet), status, note

**Dismiss**:
To close a needs-attention item with a reason, because nothing needs doing. Only an item that asks for the admin's judgement can be dismissed; one that says something is missing closes when that is there. A dismissed item comes back only if it changes, and the admin can reopen it.
_Avoid_: delete, ignore, hide, resolve

**Monthly cycle**:
The work that makes one month finished: every bank charge has a row, every row has its receipt or a clear note, cash balances, reimbursable charges are marked, and nothing is left needing attention.
_Avoid_: month close, monthly run

**Run**:
One go of the tool that changes the finance records, started by a person: it brings in what is new and files what it can. Between runs, only a click of the admin's changes the records, such as labelling an item. A monthly cycle usually takes several runs.
_Avoid_: job, sync, monthly run

**Run lock**:
The record, in the tool spreadsheet, of the one run allowed to change a program's records. A run that changes them holds it from start to end; any other has to wait, and the screens show who holds it. A run that only reads never takes it.
_Avoid_: mutex, busy flag, sync lock

**Log**:
The record of every change a run or a click of the admin's makes to a program's records, one spreadsheet a year in the Tool folder. Each change is recorded in the log before it is made. Nothing in the log is ever changed or removed.
_Avoid_: audit trail, history, change log, ledger (the import record is another thing)

**Change**:
What a run or a click did to one thing, such as filing one receipt: every cell, file and email label it touched, logged together and undone together.
_Avoid_: edit, transaction, step

**Undo**:
To put back what one change, or the last run, did. A change is undone whole or left whole: anything that somebody has changed since is kept, with the reason. An undo deletes nothing, is in the log itself, and can't be undone.
_Avoid_: revert, rollback, restore

**Problem report**:
What support gets when the admin says something went wrong: what the app was doing, the kind of error and the admin's own words. The app puts no name, amount or bank identifier in it. The admin sees it whole before it is saved, and sends the email about it themselves. The error's own words, which can hold names and amounts, are in a second file beside it.
_Avoid_: bug report, crash log, ticket, error message

**Recheck**:
Going back over rows already filled, comparing them with the bank export, their receipts and the vendor rules, and proposing corrections for the admin to accept or not.
_Avoid_: repair, audit

### Setting up

**Tool spreadsheet**:
A program's spreadsheet for the tool's own settings and state, kept apart from the finance sheet, which holds finance records only. The test copy has its own.
_Avoid_: config sheet, settings sheet

**Settings**:
The tab in the tool spreadsheet that holds one program's settings, one row each, filled in once by support: its Drive folders, bank format, money and date display, match windows and the like.
_Avoid_: config (except for the file `config.json`)

**Tool folder**:
The Drive folder that holds a program's tool spreadsheet, its logs and the problem reports sent to support, apart from the receipts' folders.
_Avoid_: settings folder

**Amazon profile**:
The browser profile on one Mac that keeps one person's Amazon sign-in. The app's is the admin's, signed in from the app; support's command line has its own. A profile is never copied between Macs.
_Avoid_: Amazon session (except for the sign-in a profile holds), Amazon login, cookies
