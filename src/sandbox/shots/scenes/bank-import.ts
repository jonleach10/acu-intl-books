// The Bank Import screen as it opens, an import found when the app is opened (going, ended, only kept, and with rows in and
// not all marked), and a file chosen: its preview, its import, the same file again, and files it refuses. Then an import
// that stopped, finished by Finish the Last Import. Every file is made up here from the demo data and held in memory.

import { addDays } from "../../../shared/dates";
import { PROBLEM_WORDS } from "../../../shared/problem-report/codes";
import { fromAnotherAccount, nextFile as fileThatStopped, reworded, withOnTop } from "../../demo-data/bank-csv";
import { bankFee, card, pendingCard, transferIn, V, type Vendor } from "../../demo-data/bookings";
import type { Viewport } from "../browser";
import { type MadeUpFile, madeUpText } from "../made-up-file";
import type { Scene, SceneStep } from "../scenes";
import type { DemoForFiles } from "../stage";
import { MAC, MONTHS_READ, open, press, see, shot, STACKED } from "./steps";

/** As narrow as a phone, or a window at the side of the screen. */
const PHONE: Viewport = { width: 390, height: 844 };

const openImport: SceneStep[] = [open, see(MONTHS_READ), { do: "click", role: "link", name: "Bank Import" }];

const CSV = "text/csv";

/** A vendor no rule names, with a long name. */
const NO_RULE: Vendor = {
  bank: "FIKTIVER GETRAENKEHANDEL AM MUSTERPLATZ",
  name: "Fiktiver Getraenkehandel am Musterplatz",
  bankCategory: "Food & drink",
  typical: 4180,
  street: "",
};

/** The demo's own file, with a week of new rows in two months on top. */
function nextText({ bank, now }: DemoForFiles): string {
  const today = { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  const ago = (days: number) => addDays(today, -days);
  return withOnTop(bank, [
    card(V.rail, ago(6), "08:12:40", 1, -7780),
    transferIn(V.society, ago(4), 125_000, "Erloes Bastelmarkt", "E.V."),
    card(V.market, ago(4), "17:31:05", 1, -5235),
    card(NO_RULE, ago(3), "12:20:18", 1, -NO_RULE.typical),
    card(V.cafe, ago(2), "15:04:51", 1, -2460),
    bankFee(ago(1), -V.fees.typical),
    pendingCard(V.hardware, today, "10:15", -3199),
  ]);
}

const nextFile = (demo: DemoForFiles): MadeUpFile => madeUpText(demo.bank.fileName, CSV, nextText(demo));

const choose = (button: string, what: string, file: (demo: DemoForFiles) => MadeUpFile): SceneStep => ({
  do: "giveFile",
  button,
  what,
  file,
});

const chooseNext = choose("Choose File...", "the bank's next file", nextFile);
const chooseAnothers = choose("Choose File...", "another account's file", (demo) =>
  madeUpText(fromAnotherAccount(demo.bank, demo.bank.fileName), CSV, fromAnotherAccount(demo.bank, nextText(demo))),
);
/** A pending row has no booking date. */
const chooseOwn = choose(
  "Choose File...",
  "the file the demo's own import had, without its pending row",
  ({ bank }) => {
    const booked = bank.text.split("\r\n").filter((line) => !line.startsWith(";"));
    return madeUpText(bank.fileName, CSV, booked.join("\r\n"));
  },
);
const chooseStatement = choose("Choose File...", "a PDF statement", () =>
  madeUpText("Kontoauszug.pdf", "application/pdf", "%PDF-1.7\nMade up\n%%EOF\n"),
);

/** Two new rows of today above the ones imported before, the newest `n` of those in other words. */
const chooseReworded = (n: number) =>
  choose("Choose File...", "the bank's next file, in other words", ({ bank, now }) =>
    madeUpText(bank.fileName, CSV, fileThatStopped(reworded(bank, n), now)),
  );

/** One payment that may be in twice is noted. With twenty of them the file is refused. */
const inOtherWords = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "finished-demo",
  viewport,
  steps: [
    ...openImport,
    chooseReworded(1),
    see("may be a duplicate. An earlier import added a payment with this date and amount"),
    see("To import the other rows without that one, download the file again with"),
    see("Import 3 Rows"),
    shot(`${name}-noted`),
    press("Cancel"),
    chooseReworded(20),
    see("This File Can't Be Imported"),
    see("20 rows in this file may be in the finance sheet already"),
    see("To import the other new rows, download the file again with"),
    shot(`${name}-refused`),
  ],
});

/** The file the import of the setups `import-stopped` and `import-never-landed` had. */
const chooseStopped = choose("Choose File...", "the file of the import that stopped", ({ bank, now }) =>
  madeUpText(bank.fileName, CSV, fileThatStopped(bank, now)),
);

/** Two days of the old year and one of the new one, as the bank gives them in January. */
const chooseOverNewYear = choose("Choose File...", "a file that goes on into 2027", ({ bank }) =>
  madeUpText(
    bank.fileName,
    CSV,
    withOnTop(bank, [
      card(V.market, { year: 2026, month: 12, day: 29 }, "17:31:05", 1, -5235),
      card(V.cafe, { year: 2026, month: 12, day: 30 }, "15:04:51", 1, -2460),
      card(V.rail, { year: 2027, month: 1, day: 4 }, "08:12:40", 1, -7780),
    ]),
  ),
);

/** Google withdraws the sign-in just as Import is clicked. The panel comes after the sentence, and doesn't repeat it. */
const signedOut = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "signed-out-meanwhile",
  viewport,
  steps: [
    ...openImport,
    chooseNext,
    see("Import 6 Rows"),
    press("Import 6 Rows"),
    see(PROBLEM_WORDS["google-signed-out"].stuck),
    see("Import the bank file didn't start"),
    shot(name),
  ],
});

const importNext: SceneStep[] = [chooseNext, see("Import 6 Rows"), press("Import 6 Rows"), see("Import Finished")];

export const BANK_IMPORT_SCENES: Scene[] = [
  {
    name: "bank-import",
    setup: "finished-demo",
    viewport: MAC,
    steps: [...openImport, see("Choose the Bank's File"), see("Choose File..."), shot("bank-import")],
  },
  {
    name: "bank-import-stacked",
    setup: "finished-demo",
    viewport: STACKED,
    steps: [...openImport, see("Choose the Bank's File"), shot("bank-import-stacked")],
  },
  {
    name: "bank-import-going",
    setup: "import-going",
    viewport: MAC,
    steps: [
      ...openImport,
      see("Importing"),
      see("Step 3 of 3: Marking rows that need no receipt"),
      see("2 rows added, in a new tab"),
      shot("bank-import-going"),
    ],
  },
  {
    name: "bank-import-ended",
    setup: "import-ended",
    viewport: MAC,
    steps: [
      ...openImport,
      see(
        "Imported 2 rows into November. The bank file is kept in Bank statements. Marked 1 row as needing no receipt.",
      ),
      see("Open Months"),
      shot("bank-import-ended"),
    ],
  },
  {
    name: "bank-import-kept",
    setup: "import-kept",
    viewport: MAC,
    steps: [
      ...openImport,
      see("File Kept"),
      see("The bank file is kept in Bank statements. It had no new rows."),
      see("Open Months"),
      shot("bank-import-kept"),
    ],
  },
  {
    name: "bank-import-unmarked",
    setup: "import-unmarked",
    viewport: MAC,
    steps: [
      ...openImport,
      see("The Import Didn't Finish"),
      see("The rows were added, but the ones that need no receipt may not all be marked."),
      see("What Was Done"),
      shot("bank-import-unmarked"),
    ],
  },
  {
    name: "bank-import-preview",
    setup: "finished-demo",
    viewport: MAC,
    steps: [
      ...openImport,
      chooseNext,
      see("Not added again"),
      see("No vendor rule"),
      see("Imported Before"),
      see("A deleted row doesn't come in again."),
      see("Import 6 Rows"),
      shot("bank-import-preview"),
    ],
  },
  {
    name: "bank-import-done",
    setup: "finished-demo",
    viewport: MAC,
    steps: [...openImport, ...importNext, see("Imported 6 rows into"), shot("bank-import-done")],
  },
  {
    name: "bank-import-again",
    setup: "finished-demo",
    viewport: MAC,
    steps: [
      ...openImport,
      ...importNext,
      chooseNext,
      see("This file has no new rows to add."),
      see("The file is kept in Bank statements."),
      shot("bank-import-again"),
    ],
  },
  {
    name: "bank-import-other-account",
    setup: "finished-demo",
    viewport: MAC,
    steps: [
      ...openImport,
      chooseAnothers,
      see("This File Can't Be Imported"),
      see("This file is for the account ending in 4321"),
      shot("bank-import-other-account"),
    ],
  },
  {
    name: "bank-import-unreadable",
    setup: "finished-demo",
    viewport: MAC,
    steps: [
      ...openImport,
      chooseStatement,
      see("Check that you downloaded the CSV export, not the PDF statement."),
      shot("bank-import-unreadable"),
    ],
  },
  {
    name: "bank-import-not-kept",
    setup: "finished-demo",
    viewport: MAC,
    steps: [
      ...openImport,
      chooseOwn,
      see("Every row in this file was imported before."),
      see("If one is missing, call support."),
      see("Keep the File"),
      shot("bank-import-not-kept"),
    ],
  },
  {
    name: "bank-import-new-year",
    setup: "new-year",
    viewport: MAC,
    steps: [
      ...openImport,
      chooseOverNewYear,
      see("This File Can't Be Imported"),
      see("download the file again with 31.12.2026 as its last day."),
      shot("bank-import-new-year"),
    ],
  },
  {
    name: "bank-import-both-years",
    setup: "import-both-years",
    viewport: MAC,
    steps: [
      ...openImport,
      chooseOverNewYear,
      see("Months Touched"),
      see("December 2026 and January 2027"),
      see("Import 3 Rows"),
      shot("bank-import-both-years-preview"),
      press("Import 3 Rows"),
      see("Import Finished"),
      see("Imported 3 rows into December 2026 and January 2027."),
      shot("bank-import-both-years-done"),
    ],
  },
  {
    name: "bank-import-next-year-fails",
    setup: "import-next-year-fails",
    viewport: MAC,
    steps: [
      ...openImport,
      chooseOverNewYear,
      see("Import 3 Rows"),
      press("Import 3 Rows"),
      see("The Import Didn't Finish"),
      see("The rows for 2026 are in the finance sheet."),
      see("It isn't known whether the rows for 2027 were added."),
      shot("bank-import-next-year-fails"),
    ],
  },
  {
    name: "bank-import-no-folder",
    setup: "no-year-folder",
    viewport: MAC,
    steps: [
      ...openImport,
      chooseNext,
      see("This File Can't Be Imported"),
      see('The folder "2026 Demo Finances" isn\'t in Drive'),
      shot("bank-import-no-folder"),
    ],
  },
  {
    name: "bank-import-phone",
    setup: "finished-demo",
    viewport: PHONE,
    steps: [
      ...openImport,
      chooseNext,
      see("Import 6 Rows"),
      shot("bank-import-phone-preview"),
      press("Import 6 Rows"),
      see("Import Finished"),
      see("Imported 6 rows into"),
      shot("bank-import-phone-done"),
      chooseNext,
      see("This file has no new rows to add."),
      see("The file is kept in Bank statements."),
      shot("bank-import-phone-again"),
    ],
  },
  {
    name: "bank-import-phone-other-account",
    setup: "finished-demo",
    viewport: PHONE,
    steps: [
      ...openImport,
      chooseAnothers,
      see("This file is for the account ending in 4321"),
      shot("bank-import-phone-other-account"),
    ],
  },
  {
    name: "bank-import-finish",
    setup: "import-stopped",
    viewport: MAC,
    steps: [
      ...openImport,
      chooseStopped,
      see("The Last Import Didn't Finish"),
      see("Finishing adds them to the import record."),
      shot("bank-import-to-finish"),
      press("Finish the Last Import"),
      see("Last Import Finished"),
      see("2 rows added to the import record."),
      shot("bank-import-finished"),
      chooseStopped,
      see("This file has no new rows to add."),
      shot("bank-import-after-finish"),
    ],
  },
  {
    name: "bank-import-never-landed",
    setup: "import-never-landed",
    viewport: MAC,
    steps: [
      ...openImport,
      chooseStopped,
      see("Look for These Rows First"),
      see("None of its 2 rows reached the sheet."),
      shot("bank-import-never-landed"),
      press("Finish the Last Import"),
      see("2 rows never reached the finance sheet: import the file again."),
      chooseStopped,
      see("Import 2 Rows"),
      press("Import 2 Rows"),
      see("Import Finished"),
      shot("bank-import-landed-after-all"),
    ],
  },
  inOtherWords("bank-import-other-words", MAC),
  inOtherWords("bank-import-phone-other-words", PHONE),
  signedOut("bank-import-signed-out", MAC),
  signedOut("bank-import-phone-signed-out", PHONE),
  {
    name: "bank-import-stops-meanwhile",
    setup: "import-stops-meanwhile",
    viewport: MAC,
    steps: [
      ...openImport,
      chooseNext,
      see("Import 6 Rows"),
      press("Import 6 Rows"),
      see("The Last Import Didn't Finish"),
      see("Finishing adds them to the import record."),
      shot("bank-import-stops-meanwhile"),
    ],
  },
  {
    name: "bank-import-phone-finish",
    setup: "import-never-landed",
    viewport: PHONE,
    steps: [
      ...openImport,
      chooseStopped,
      see("Look for These Rows First"),
      see("None of its 2 rows reached the sheet."),
      shot("bank-import-phone-finish"),
    ],
  },
];
