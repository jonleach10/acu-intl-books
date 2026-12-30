// Filing a cash receipt on the Cash tab: on a new line, with the next one waiting behind it and taken back, filed with its
// Undo and undone, on a line that is there, on one of several, beside another payment of its amount, refused as a copy, what
// else it can be, and from a bank line that was suggested. Each on a Mac and on a phone's width.

import type { Viewport } from "../browser";
import type { Scene, SceneStep } from "../scenes";
import type { Setup } from "../stage";
import { MAC, MONTHS_READ, open, press, see, shot } from "./steps";

const SLIM: Viewport = { width: 390, height: 844 };
const FILE = "File on Cash Tab";
const NEW_LINE = "Files to: Cash, Beispiel Bäckerei, 12.10.2026, €8.88.";
const NEXT = "Files to: Cash, Muster Blumen, 13.10.2026, €6.66.";
const FILED = "Cash, Beispiel Bäckerei, 12.10.2026, €8.88";
/** Said once the button can be clicked, a moment after the preview. */
const ready = see("This is ready.");
const LOOKS_LIKE = "This looks like its bank line.";
const toReceipts = (first: string): SceneStep[] => [
  open,
  see(MONTHS_READ),
  { do: "click", role: "link", name: "Receipts" },
  see(first),
];
const toCard = toReceipts("It was paid in cash, so no bank line fits.");

/** One scene on a Mac, and the same at 390 px. */
const both = (name: string, setup: Setup, steps: (suffix: string) => SceneStep[], to = toCard): Scene[] =>
  [
    { suffix: "", viewport: MAC },
    { suffix: "-slim", viewport: SLIM },
  ].map(({ suffix, viewport }) => ({
    name: `${name}${suffix}`,
    setup,
    viewport,
    steps: [...to, ...steps(suffix)],
  }));

export const CASH_RECEIPT_SCENES: Scene[] = [
  // The filing is held at its first write, so that it is still on its way.
  ...both("cash-receipt-new-line", "receipts-cash-new", (suffix) => [
    ...[see(NEW_LINE), ready, shot(`cash-receipt-new-line${suffix}`)],
    { do: "fill", role: "textbox", name: "What For", text: "Coffee for the group" },
    ...[see("CASH PAYMENT Coffee for the group"), ready, shot(`cash-receipt-what-for${suffix}`)],
    ...[{ do: "hold", step: 1 } as const, press(FILE), see("1 receipt is still being saved")],
    // No vendor rule names the next one's shop.
    ...[see("Fill in the vendor, the total and the date first."), shot(`cash-receipt-saving${suffix}`)],
    { do: "fill", role: "textbox", name: "Vendor", text: "Muster Blumen" },
    ...[see(NEXT), ready, press(FILE), press("2 receipts are still being saved"), see("Take Back")],
    ...[shot(`cash-receipt-in-line${suffix}`), press("Take Back: Cash, Muster Blumen, 13.10.2026, €6.66"), see(NEXT)],
    { do: "release" },
    ...[see(`Filed: ${FILED}`), see(NEXT), ready, shot(`cash-receipt-filed${suffix}`)],
    ...[press(`Undo: ${FILED}`), see("What the undo puts back"), press("Undo Change"), see("Undid 1 change")],
    ...[see("2 receipts to go"), ready, shot(`cash-receipt-undone${suffix}`)],
  ]),
  ...both("cash-receipt-line-there", "receipts-cash-there", (suffix) => [
    see("Files to the Cash line already there: BEISPIEL BÄCKEREI, 12.10.2026, €8.88."),
    ...[ready, shot(`cash-receipt-line-there${suffix}`)],
  ]),
  ...both("cash-receipt-choice", "receipts-cash-choice", (suffix) => [
    see("More than one line on the Cash tab fits. Which one is it?"),
    ...[see("Choose the Cash line first."), shot(`cash-receipt-choice${suffix}`)],
    press("Beispiel Bäckerei, 14.10.2026, €8.88"),
    see("Files to the Cash line already there: Beispiel Bäckerei, 14.10.2026, €8.88."),
    ...[ready, shot(`cash-receipt-chosen${suffix}`)],
  ]),
  ...both("cash-receipt-another", "receipts-cash-another", (suffix) => [
    see("This may be a payment already on the Cash tab: Bäckerei am Musterplatz, 13.10.2026, €8.88."),
    ...[see("Choose the Cash line first."), shot(`cash-receipt-another${suffix}`)],
    ...[press("New Cash Line"), see(NEW_LINE), ready, shot(`cash-receipt-another-chosen${suffix}`)],
  ]),
  ...both("cash-receipt-copy", "receipts-cash-copy", (suffix) => [
    ...[see("This looks like a copy of a cash receipt already on the Cash tab"), shot(`cash-receipt-copy${suffix}`)],
  ]),
  ...both("cash-receipt-something-else", "receipts-cash-new", (suffix) => [
    ...[see(NEW_LINE), ready, press("It's Something Else"), see("What is it?")],
    shot(`cash-receipt-something-else${suffix}`),
  ]),
  // A bank line is suggested, and the receipt was paid in cash all the same.
  ...both(
    "cash-receipt-beside-line",
    "receipts-to-file",
    (suffix) => [
      ...[press("It's Something Else"), see("What is it?"), shot(`cash-receipt-beside-line${suffix}`)],
      ...[press("It Was Paid in Cash"), see("Files to: Cash, Beispiel Drogerie, 07.10.2026, €11.23."), ready],
      shot(`cash-receipt-from-line${suffix}`),
    ],
    toReceipts(LOOKS_LIKE),
  ),
];
