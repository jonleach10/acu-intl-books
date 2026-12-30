// Bank identifiers in text: the one place their patterns live. Everything that could carry one out of the
// process (a reading stored in the manifest, a sheet cell, a report, a log line) goes through here first.

/** Two letters, two check digits and 11 to 30 letters or digits, in one piece: an IBAN, or a SEPA creditor ID. */
const IBAN_WHOLE = String.raw`[A-Z]{2}\d{2}[A-Z0-9]{11,30}`;

/**
 * The same, printed in groups of four with a short last group. Any one whitespace character parts the groups:
 * text copied from a web page or a PDF carries no-break spaces, and a cell can wrap an IBAN onto a second line.
 */
const IBAN_GROUPED = String.raw`[A-Z]{2}\d{2}(?:\s[A-Z0-9]{4}){2,7}(?:\s[A-Z0-9]{1,4})?(?:(?<=\d{4})\d{4,})?`;

/** The hyphens people type and documents print: plain, non-breaking, or a short dash. */
const HYPHENS = String.raw`\-\u2010-\u2013\u2212`;
const HYPHEN = `[${HYPHENS}]`;

/** What may part a number's groups on one line, always the same one between them: a space, a hyphen or a dot. */
const SPACES = String.raw` \u00a0\u2007\u2009\u202f`;
const NARROW = `[${SPACES}.${HYPHENS}]`;
/** Or, as scanned text and a table's columns have them: two spaces, a tab, or a hyphen with a space on each side. */
const WIDE = String.raw`(?:[${SPACES}]{2}|\t|[${SPACES}]${HYPHEN}[${SPACES}])`;
const MARK = `(?:${NARROW}|${WIDE})`;
/** Or uneven, for what a label names and for the check before reading: up to four blanks, also round a hyphen. */
const BLANK = String.raw`[${SPACES}\t]`;
const UNEVEN = `(?:${BLANK}{1,4}|${BLANK}{0,4}${HYPHEN}${BLANK}{0,4})`;

/**
 * The same in groups of four parted by hyphens, by dots or by wide marks, with at least 15 characters in all, as the
 * shortest IBAN has. A licence key or a file name can be grouped like that, so it must hold an account number: ten digits
 * after at most four letters of a bank code.
 */
const ibanMarked = (mark: string): string =>
  String.raw`(?=[A-Z]{2}\d{2}(?:${mark}?[A-Z]){0,4}(?:${mark}?\d){10})` +
  String.raw`[A-Z]{2}\d{2}(?:${mark}[A-Z0-9]{4}){2}(?:(?:${mark}[A-Z0-9]{4}){1,5}(?:${mark}[A-Z0-9]{1,3}(?![A-Z0-9])|\d{4,})?|${mark}[A-Z0-9]{3}(?![A-Z0-9]))`;
const IBAN_HYPHENS = ibanMarked(HYPHEN);
const IBAN_DOTS = ibanMarked(String.raw`\.`);
const IBAN_WIDE = ibanMarked(WIDE);

/** An IBAN in one piece or in groups parted by spaces. */
const IBAN_PRINTED = new RegExp(`${IBAN_WHOLE}|${IBAN_GROUPED}`, "g");
const IBAN = new RegExp(`${IBAN_WHOLE}|${IBAN_GROUPED}|${IBAN_HYPHENS}|${IBAN_DOTS}|${IBAN_WIDE}`, "g");

/**
 * The same shapes in any case, for the check before reading, but only standing as their own word: a till
 * receipt's TSE serial number is a long run of hex, often in lower case, that holds an IBAN's shape inside it.
 */
const inAnyCase = (iban: RegExp): RegExp => new RegExp(`(?<![A-Z0-9])(?:${iban.source})(?![A-Z0-9])`, "gi");
const IBAN_ANY_CASE = inAnyCase(IBAN);
const IBAN_PRINTED_ANY_CASE = inAnyCase(IBAN_PRINTED);

/**
 * An IBAN in one piece in any case, for `maskIban`: two letters, two check digits, at most four letters of a bank
 * code, then ten digits or more (a German IBAN holds 18). No word boundary, so an IBAN glued to a word is found;
 * a word, a year and a month run together (`kontoauszug2026september`) isn't one, though it is once upper-cased.
 */
const IBAN_ACCOUNT_ANY_CASE = /[A-Z]{2}\d{2}(?=[A-Z0-9]{11})[A-Z]{0,4}\d{10}/i;

/**
 * Looser, for the check before reading: DE and 20 digits in any grouping, parted by spaces, single dots or
 * one line break (a cell or a narrow column wraps an IBAN), where OCR may read O for 0 and I or l for 1. Or parted by
 * hyphens alone: with spaces as well, a VAT number and the phone number after it would be one.
 * Run on upper-case text.
 */
const IBAN_DE_LOOSE = new RegExp(
  String.raw`\bDE(?:(?:(?:[^\S\r\n]*\r?\n[^\S\r\n]*|[^\S\r\n]+|\.)?[0-9OIL]){20}|(?:${HYPHEN}?[0-9OIL]){20})`,
  "g",
);

/** The most OCR slips a loose match may hold and still count: the rest of its 20 places are digits. */
const MAX_OCR_SLIPS = 4;
const IBAN_FIELD = new RegExp(`^${IBAN_WHOLE}$`);

/** The 00 that dials a country. One inside another number, such as RE-2026-0042 or one left out, dials nothing. */
const DIALS_00 = String.raw`(?<![0-9A-Za-z]|[\d…][./${HYPHENS}])00`;

/**
 * A run of eight digits or more that ends right before the mark, up to its last four: it goes whole with the groups after
 * it. Cut into, what stays would be too short for the long-run rule to find. Tried only where a run starts, so a long one
 * takes no longer.
 */
const runBefore = (mark: string): string => String.raw`(?:(?<!\d)\d{4,}(?=\d{4}${mark}))?`;

/** Three or more groups of four digits: a card number as printed. */
const CARD_SPACED = String.raw`\d{4}(?: \d{4}){2,}`;

/**
 * The same, with the last digit of a 4-4-5 card, and the end of a 4-6-5 or 4-6-4 card that stands right after another
 * number: the two read as fours up to the middle of the card's six digits. Left alone: a postcode after a phone number
 * dialled with 00, and fours that the rule finds next.
 */
const CARD = new RegExp(
  runBefore(" ") +
    CARD_SPACED +
    String.raw`(?:\d{4,}|\d(?!\d)|(?<!${DIALS_00}[1-9]\d{1,2} \d{4} \d{4})\d{2} \d{4,5}(?!\d|[.,]\d{2}(?![.,]?\d)| \d{4} \d{4}))?`,
  "g",
);

/**
 * Not right after a country code, with a plus or dialled with 00: what follows is a phone number, and a postcode, a year
 * or an extension after that gives it a card's groups. The code may be joined to the number (+4144), stand in brackets,
 * or have the (0) of a landline after it. A wide mark after the code counts only before a number parted by wide marks.
 */
const NOT_DIALLED =
  String.raw`(?<!\+\d{0,3})` +
  String.raw`(?<!(?:\+[${SPACES}]?|${DIALS_00})[1-9]\d{0,2}\)?(?:[${SPACES}./${HYPHENS}]|[${SPACES}./${HYPHENS}]?\(0\)[${SPACES}./${HYPHENS}]?|(?:${WIDE}|${WIDE}?\(0\)${WIDE}?)(?=\d{4}${WIDE})))`;

/** A pattern that nothing matches: a narrow mark parts no columns, so there is no next one. */
const NO_COLUMN = "(?!)";

/**
 * A whole card number in groups of four, 14 digits or more, parted by any mark. Three groups alone aren't one here:
 * phone numbers and a date with its time are written so. Left alone: a year with a day or years after it, and a phone
 * number with a 0 or dialled with 00, also with a postcode or a year after it.
 * The last group is never the start of `next`, a table's next column, nor the middle of a 4-6-5 or 4-6-4 card.
 */
const cardFours = (mark: string, next = NO_COLUMN): string =>
  runBefore(mark) +
  String.raw`(?!(?:19|20)\d{2}(?<year>${mark})(?:(?:19|20)\d{2}|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))\k<year>)` +
  String.raw`(?!(?<!\d)0[1-9]\d{2}(?<area>${mark})\d{4}\k<area>\d{4}\k<area>\d{2,5}(?!\d|\k<area>\d{4}))` +
  String.raw`(?!(?<!\d)00[1-9]\d(?<dial>${mark})\d{4}\k<dial>\d{4}\k<dial>\d{2,4}(?:\k<dial>\d{4,5})?(?!\d|\k<dial>\d{4}))` +
  String.raw`(?=\d{4}${mark})${NOT_DIALLED}` +
  String.raw`\d{4}(?<fours>${mark})\d{4}(?:\k<fours>\d{4})+\k<fours>(?!${next}|\d{6}\k<fours>\d{4,5}(?!\d))\d{2,}`;

/**
 * A card number as American Express (4-6-5) and Diners Club (4-6-4) print it, and one of 13 digits (4-4-5). No card
 * starts like a year, or with a 0, as a phone number does with a postcode or a year after it. The 4-4-5 with four digits
 * more before it is such a phone number's end. After a space or a tab, an amount with its cents isn't the last group.
 *
 * A receipt number, a trace number and a card's first group read as a 4-6-4 too, and the rest of the card would stay. So
 * a 4-6-4 goes together with a card that can start at its last group: `sharing` is what can follow that.
 */
const cardUneven = (mark: string, next = NO_COLUMN): string => {
  const sharing = String.raw`(?:\k<uneven>(?!${next})\d{4}){2,}|\k<uneven>\d{4}\k<uneven>(?!${next})\d{5}`;
  return (
    String.raw`(?<!\d)(?!19|20|00?[1-9])(?=\d{4}${mark})${NOT_DIALLED}\d{4}(?<uneven>${mark})` +
    String.raw`(?:(?:\d{6}\k<uneven>\d{4}\k<uneven>)*\d{6}\k<uneven>(?!${next})(?:\d{4}(?:${sharing})|\d{4,5})` +
    String.raw`|\d{4}\k<uneven>\d{5}(?<!\d{4}\k<uneven>\d{4}\k<uneven>\d{4}\k<uneven>\d{5}))(?!\d)` +
    String.raw`(?!(?<=[${SPACES}\t]\d{4,5})[.,]\d{2}(?![.,]?\d))`
  );
};

/**
 * An ID in the UUID form, as an Amazon document's link holds one: some hold four groups of digits by chance. It holds a
 * letter, looked for in its own 36 characters only: a look to the end of the text from each hyphen would take seconds.
 */
const UUID = String.raw`(?<![0-9A-Za-z])(?=[0-9A-Fa-f]{8}-)(?=[0-9-]{0,35}[A-Fa-f])[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}(?![0-9A-Za-z])`;

/** Eight or more digits in a row: an account number, a mandate, a long reference. */
const LONG_DIGIT_RUN = /\d{8,}/;
const DIGITS = new RegExp(LONG_DIGIT_RUN.source, "g");

/** The months as German and English write them, whole and short. */
const MONTH_NAMES =
  "Januar|Jänner|January|Jan|Februar|Feber|February|Feb|März|Maerz|March|Mär|Mrz|Mar|April|Apr|Mai|May|Juni|June|Jun|" +
  "Juli|July|Jul|August|Aug|September|Sept|Sep|Oktober|October|Okt|Oct|November|Nov|Dezember|December|Dez|Dec";
/** One of them, with an umlaut as one character or two. */
const ANY_MONTH = ["NFC", "NFD"].map((form) => MONTH_NAMES.normalize(form)).join("|");
/** The same as a word of its own: not Marken, and not Mai-Rechnung. */
const MONTH = String.raw`(?:${ANY_MONTH})(?!${HYPHEN}?[A-Za-z\u00c0-\u024f\u0300-\u036f])`;

const DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
/** A day and its month after a full stop: 12. Oktober, or 12. 10. with a space. */
const DAY_AND_MONTH = String.raw`${DAY}\.(?:\s?${MONTH}|\s(?:0?[1-9]|1[0-2])\.(?!\d{2}(?!\d)))`;

/** A label glued to the end of a number. A Google ID can hold a label in its letters, so a digit alone is not enough. */
const GLUED = String.raw`(?<=${MARK}\d{1,4}|\d{5})`;
const LABEL_START = String.raw`(?:\b|${GLUED})`;

/** An amount with its cents: 45,00, 1.234,50 or 1,234.50. The mark in its thousands is never the one before its cents. */
const AMOUNT = String.raw`(?:\d{1,5}[.,]|\d{1,3}(?:[.']\d{3}){1,2},|\d{1,3}(?:[,']\d{3}){1,2}\.)\d{2}(?![.,]?\d)`;
/** The same with a space in its thousands. A number's groups before an amount look like that too. */
const AMOUNT_SPACED = String.raw`\d{1,3}[${SPACES}]\d{3}[.,]\d{2}(?![.,]?\d)`;
/** A date or a time standing by itself: 12.10.2026, 12.10.26, 2026-10-12, 12 Oct or 14:05. */
const DATE_OR_TIME =
  String.raw`(?:\d{1,2}[./${HYPHENS}]\d{1,2}[./${HYPHENS}](?:19|20)\d{2}|${DAY}[./${HYPHENS}](?:0?[1-9]|1[0-2])[./${HYPHENS}]\d{2}|` +
  String.raw`(?:19|20)\d{2}${HYPHEN}\d{2}${HYPHEN}\d{2}|\d{1,2}:\d{2})(?!\d)|${DAY_AND_MONTH}|${DAY}\s?${MONTH}`;

/** What a table's next column can start with, where a number's next group could stand. */
const NEXT_COLUMN = [
  // A day with its month in words.
  `${DAY_AND_MONTH}|${DAY}\\s?${MONTH}`,
  // A date, a time, an order or a phone number, by the mark in it.
  String.raw`\d+[:/.'${HYPHENS}]\d`,
  // An amount with its cents, also in thousands parted by a space or a comma.
  String.raw`(?:\d+|\d{1,3}(?:[${SPACES},]\d{3})+)[.,]\d{2}(?![.,]?\d)`,
].join("|");
/** Or, after a labelled number, a phone number with a space or a spaced slash. A card can end like its area code. */
const PHONE_SPACED = String.raw`0\d+(?:[${SPACES}]|[${SPACES}]?/[${SPACES}]?)\d{2,}(?![\d:.,])`;

/** What can stand between a label's words, and before its colon. */
export const LABEL_GAP = `${MARK}?`;
const NUMBER_WORD = String.raw`(?:${LABEL_GAP}(?:Nummer|Nr\.?))?`;
const TO_NUMBER = String.raw`(?:${LABEL_GAP}:)?\s*`;

/** Any letter: `\b` and `[A-Z]` know no umlaut. */
const LETTER = String.raw`[A-Za-z\u00c0-\u024f\u0300-\u036f]`;
/** Skonto and its compounds. Other words end in "skonto" too: Vereinskonto, Erlöskonto and Abschlusskonto are accounts. */
const DISCOUNT = `(?:(?<!${LETTER})|Di|Bar|Kass(?:en|a)|Gesamt|Kunden|Liefer(?:anten|er)|Sofort|Sonder|Extra|[fg]s)Skonto`;
/**
 * The start of a word whose Konto is no bank's: a customer's, points, hours, rent, bookkeeping. One that isn't here counts
 * as a bank's, so its number goes, however short.
 */
const NOT_A_BANKS =
  "(?:Kunden|Nutzer|Mitglieds|Vertrags|Punkte|Treue|Bonus|Pr(?:\u00e4|a\u0308|ae)mien|Rabatt|Stempel|Guthaben|Pfand|Zeit|Stunden|Urlaubs|" +
  "Miet(?:er)?|Buchungs|Sach|Erl(?:\u00f6|o\u0308|oe)s|Aufwands|Kosten)";
/** A number of one to four digits in all, before the next column or nothing more of it. */
const SHORT_NUMBER = String.raw`\d(?:[${SPACES}.,/${HYPHENS}]?\d){0,3}(?![.,/${HYPHENS}]?\d|${UNEVEN}(?!${NEXT_COLUMN})\d)`;
/**
 * A word that ends in Konto, such as Spendenkonto. What stands after it is no account's number when it is an amount, a
 * date or a time, or when it is short and the account no bank's.
 */
const KONTO_WORD =
  String.raw`[A-Z]*(?<=${LETTER})Konto(?<!${DISCOUNT})` +
  String.raw`(?!${NUMBER_WORD}${TO_NUMBER}(?:${AMOUNT}|${AMOUNT_SPACED}|${DATE_OR_TIME}))` +
  String.raw`(?!(?<=${NOT_A_BANKS}Konto)${NUMBER_WORD}${TO_NUMBER}${SHORT_NUMBER})`;

/** What names an account number or a bank code, in any case, and what separates it from the number. */
const ACCOUNT_LABEL =
  String.raw`${LABEL_START}((?:(?<!${LETTER})Konto|${KONTO_WORD})${NUMBER_WORD}|Kto\.?(?:${LABEL_GAP}Nr\.?)?|` +
  String.raw`Account${LABEL_GAP}(?:Number|No\.?|Nr\.?)|Sort${LABEL_GAP}Code|BLZ|Bankleitzahl)(${TO_NUMBER})`;

/**
 * The groupings the plain rules don't know, and the IDs to step over. The narrow marks go first: a number in wide ones
 * beside a card in narrow ones could take a group that the other needs. Groups of four parted by plain spaces are left to
 * `CARD`, which keeps a date or an amount after them.
 */
const GROUPED = [
  { ibans: `${IBAN_HYPHENS}|${IBAN_DOTS}`, card: `${cardFours(`(?! )${NARROW}`)}|${cardUneven(NARROW)}` },
  { ibans: IBAN_WIDE, card: `${cardFours(WIDE, NEXT_COLUMN)}|${cardUneven(WIDE, NEXT_COLUMN)}` },
].map(({ ibans, card }) => new RegExp(`(?<uuid>${UUID})|(?:${ibans})|(?<card>${card})`, "g"));
/** A whole card in plain fours, for the check before reading: `CARD` takes three groups too, which phone numbers have. */
const CARD_PLAIN = new RegExp(cardFours(" "), "g");

/**
 * A gap wider than one mark between two groups of a labelled number, not before the next column. After seven digits in
 * one piece or more, blanks end the number: what follows is a count or a price.
 */
const GAP_WITHIN =
  String.raw`(?!${NARROW}\d)${UNEVEN}(?:(?!${NEXT_COLUMN}|${PHONE_SPACED})(?<!\d{7}${BLANK}+)` +
  // After a hyphen, groups parted by hyphens go on with the number, but for a date, a phone or an order number.
  String.raw`|(?<=${HYPHEN}${BLANK}*)(?!(?:19|20)\d{2}${HYPHEN}|\d{1,2}${HYPHEN}\d{1,2}${HYPHEN}(?:19|20)|0\d+${HYPHEN}\d{5}|\d{3}${HYPHEN}\d{7})(?=\d+${HYPHEN}\d))`;

/**
 * A card's groups after a label, each of four digits or more. They go also when a dot and a digit follow, as they do
 * without a label, but for an amount with its cents after a space.
 */
const CARD_AFTER_LABEL = String.raw`\d{4}(?:(?:${NARROW}|${GAP_WITHIN})\d{4,}){2,}(?!\d|(?<=[${SPACES}]\d+)(?:\.\d{2}(?!\d)|,\d{2}(?![.,]?\d)))`;

/**
 * The next group after a narrow mark. One before a dot and a digit is a date's or an amount's, and a day before its month
 * is a date's. After a space, one with its cents is an amount; one with a space in its thousands only after seven digits in
 * one piece, or its first group could be the number's. Before any other dot a group is the number's last.
 */
const NEXT_GROUP =
  String.raw`(?!\.)${NARROW}(?!${DAY_AND_MONTH}|(?<=[${SPACES}])${AMOUNT}|(?<=\d{7}[${SPACES}])${AMOUNT_SPACED})` +
  String.raw`\d+(?!\d|\.\d)`;

/** An account number or a bank code after its label, in one piece or in groups, also with uneven gaps between them. */
const LABELLED_ACCOUNT = new RegExp(
  String.raw`${ACCOUNT_LABEL}(?:${CARD_AFTER_LABEL}|\d+)(?:\.\d+|${NEXT_GROUP}|${GAP_WITHIN}\d+)*`,
  "gi",
);

/**
 * A label, then the value it names, where the value alone is too short to tell from other text. The label
 * and what separates it stay; the value goes. A BIC's and a mandate's labels are matched as documents print them.
 */
const LABELLED = [
  // A BIC: four letters for the bank, two for the country, two for the place, and an optional branch.
  new RegExp(String.raw`${LABEL_START}(BIC|SWIFT(?:-Code)?)(:?\s*)[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?\b`, "g"),
  LABELLED_ACCOUNT,
  // A SEPA mandate reference.
  new RegExp(
    String.raw`${LABEL_START}(Mandatsreferenz(?:nummer|-Nr\.?)?|Mandate [Rr]eference|Mandats-Ref\.?)(:?\s*)[A-Za-z0-9][A-Za-z0-9\-/.]*`,
    "g",
  ),
];

/**
 * Every bank identifier in the text replaced with "…". Short numbers stay, as do Amazon order numbers
 * (groups of 3 and 7 digits) and Amazon invoice numbers (two letters, two digits and fewer than 11 more).
 */
export function scrubBankIds(text: string): string {
  return scrubGoogleId(text).replace(DIGITS, "…");
}

/**
 * An ID Google gave the run (a Drive file or folder ID, a Gmail message or label ID) with every bank identifier
 * removed except a bare run of digits: Google's IDs often hold one, and undo needs the ID whole (#52b Q-D (b)).
 * The IBAN, card and labelled-value rules still apply. Never for text a person wrote or a record holds.
 */
export function scrubGoogleId(id: string): string {
  const unlessUuid = (found: string, ...rest: unknown[]): string => {
    const { uuid } = rest.at(-1) as Record<string, string | undefined>;
    return uuid === undefined ? "…" : found;
  };
  // The groupings before plain fours: those can start at a card's last group and take the two numbers after it, and what
  // is left of the card then has a shape that no rule knows.
  return GROUPED.reduce(
    (text, groups) => text.replace(groups, unlessUuid),
    scrubLabelled(id).replace(IBAN_PRINTED, "…"),
  ).replace(CARD, "…");
}

/** Without every labelled value only, for a check that looks at what a label names. */
export function scrubLabelled(text: string): string {
  return LABELLED.reduce((t, label) => t.replace(label, "$1$2…"), text);
}

/** The labelled values with an account's groups parted by plain spaces only, up to one that a dot follows. */
const LABELLED_SPACED = LABELLED.map((label) =>
  label === LABELLED_ACCOUNT ? new RegExp(String.raw`${ACCOUNT_LABEL}\d+(?: \d+(?![\d.]))*`, "gi") : label,
);

/**
 * The text without what stands in one piece or in groups parted by plain spaces, and with every other grouping left in.
 * For a check that refuses or holds a text, beside `scrubBankIds`: a number left out can break up the ID, the email
 * or the IBAN it stands in, so the check would find nothing.
 */
export function scrubSpacedOnly(text: string): string {
  return LABELLED_SPACED.reduce((t, label) => t.replace(label, "$1$2…"), text)
    .replace(IBAN_PRINTED, "…")
    .replace(new RegExp(CARD_SPACED, "g"), "…")
    .replace(DIGITS, "…");
}

/** Letters, digits, "_" and "-": the characters of a Drive ID, and so of any word the report scrub weighs. */
const ID_CHAR = "A-Za-z0-9_-";

/** A link to a Google or Amazon page: the Drive, Gmail or order ID in it is one a report needs whole. */
const KEPT_LINK = String.raw`https?://(?:[a-z0-9-]+\.)*(?:google\.com|amazon\.[a-z]{2,3}(?:\.[a-z]{2})?)(?:[/?#][^\s)\]|<>"']*)?`;

/** Lower-case hex of 16 or more, with a letter and a digit: a Gmail message ID, a checksum or a commit. */
const HEX_ID = `(?<![${ID_CHAR}])(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{16,}(?![${ID_CHAR}])`;

/** A run's ID, as `newRunId` makes it: its date, its time and a short hex. */
const RUN_ID = `(?<![${ID_CHAR}])\\d{8}-\\d{6}-[0-9a-f]{6}(?![${ID_CHAR}])`;

/** A word of 25 or more ID characters with a capital, a small letter and a digit: the shape of a Drive ID. */
const DRIVE_ID_SHAPE = `(?<![${ID_CHAR}])(?=[${ID_CHAR}]*[A-Z])(?=[${ID_CHAR}]*[a-z])(?=[${ID_CHAR}]*[0-9])[${ID_CHAR}]{25,}(?![${ID_CHAR}])`;

/**
 * An IBAN in one piece in any case, standing as its own word and holding an account number as `maskIban` reads one.
 * In lower case it looks like hex (`de00…`), so it goes before any ID is kept. A checksum that only starts like an
 * IBAN has no ten-digit run after its first letters, so it stays.
 */
const IBAN_WORD_ANY_CASE = new RegExp(
  `(?<![A-Z0-9])(?=${IBAN_ACCOUNT_ANY_CASE.source})${IBAN_WHOLE}(?![A-Z0-9])`,
  "gi",
);

const KEPT_IN_REPORT = new RegExp(`${KEPT_LINK}|${HEX_ID}|${RUN_ID}|(?<drive>${DRIVE_ID_SHAPE})`, "g");

/**
 * A report's text with every bank identifier replaced with "…" (ADR 0002), for the shared report writer. The
 * IDs a report needs whole stay whole: a Google or Amazon link and the Drive, Gmail or order ID in it, a Drive ID, a
 * Gmail message ID (and a checksum or a commit, hex as it is), a run ID, an Amazon order number and an Amazon invoice
 * number. The IBAN, card and labelled-value rules run on the whole text, kept IDs included, as `scrubGoogleId` runs
 * them, and so does an IBAN in lower or mixed case standing as its own word; only the long-digit rule skips a kept ID. A word of Drive ID shape that holds a long digit run isn't kept:
 * a file name can glue an account number between two words (`Kontoauszug…Oktober2026`) and look like an ID, and
 * a real Drive ID that loses its run now and then is a broken link, which is better than a leak.
 */
export function scrubReportText(text: string): string {
  const clean = scrubGoogleId(text).replace(IBAN_WORD_ANY_CASE, "…");
  let out = "";
  let at = 0;
  for (const match of clean.matchAll(KEPT_IN_REPORT)) {
    const word = match[0];
    if (match.groups?.drive !== undefined && LONG_DIGIT_RUN.test(word)) continue;
    out += clean.slice(at, match.index).replace(DIGITS, "…") + word;
    at = match.index + word.length;
  }
  return out + clean.slice(at).replace(DIGITS, "…");
}

/**
 * How many IBAN shapes the text holds: a count, never the values, so no caller can log one by mistake.
 * Looser than `scrubBankIds`, for the check before a scan is read, where a false hit costs little: it
 * takes every shape the scrub removes, the same shapes in lower case when they stand as their own word,
 * and a German IBAN in odd groupings or with a few OCR slips.
 */
export function findIbanShapes(text: string): number {
  return countIbans(text, IBAN, IBAN_ANY_CASE);
}

function countIbans(text: string, capitals: RegExp, anyCase: RegExp): number {
  const asPrinted = text.match(capitals)?.length ?? 0;
  const rest = text.replace(capitals, " ");
  const inAnyCase = rest.match(anyCase)?.length ?? 0;
  return asPrinted + inAnyCase + looseIbans(rest.replace(anyCase, " "));
}

function looseIbans(text: string): number {
  return (text.toUpperCase().match(IBAN_DE_LOOSE) ?? []).filter(
    (shape) => (shape.slice(2).match(/[OIL]/g)?.length ?? 0) <= MAX_OCR_SLIPS,
  ).length;
}

/**
 * How many IBAN shapes are left once what stands in one piece or in groups parted by plain spaces is out: a German one
 * parted by dots or with letters read for digits, or one in small letters that was glued to a number. The scrub can take
 * such a one's groups for a card's and leave its ends, so no check finds it afterwards. The check before reading holds a
 * scan with one. One parted by hyphens isn't counted: the scrub takes it whole. A count, never the values.
 */
export function findUnsureIbanShapes(text: string): number {
  // One in groups, glued to the number before it, starts there: the scrub takes that number.
  const parted = text.replace(/(?<=\d)(?=[A-Z]{2}\d{2}[^A-Z0-9])/gi, " ");
  const rest = scrubSpacedOnly(parted).replace(new RegExp(IBAN_HYPHENS, "g"), "…");
  return countIbans(rest, IBAN_PRINTED, IBAN_PRINTED_ANY_CASE);
}

/**
 * What only the check before reading counts as a card or an account number, since the scrub takes its long runs anyway:
 * 14 to 19 digits in one piece, two groups of 8 and 8 or of 6 and 10, and a bank code, an account and its check digit. A
 * till's barcode has 13.
 */
const NUMBER_LONG = new RegExp(
  String.raw`(?<!\d)(?:\d{14,19}|\d{8}${NARROW}\d{8}|\d{6}${NARROW}\d{10}|\d{8}${NARROW}\d{10}${NARROW}\d)(?!\d)`,
  "g",
);

/** The text as if its gaps were even: one to four blanks are one space, and a hyphen has no space round it. */
function withEvenGaps(text: string): string {
  return text
    .replace(new RegExp(`${BLANK}{0,4}${HYPHEN}${BLANK}{0,4}`, "g"), "-")
    .replace(new RegExp(`(?<!${BLANK})${BLANK}{1,4}(?!${BLANK})`, "g"), " ");
}

/**
 * How many card numbers and labelled account numbers the text holds, for the check before reading: in the groupings the
 * scrub knows and those of `NUMBER_LONG`, as they stand or, when there is none, with the gaps between groups made even.
 * A count, never the values. It isn't every card: one in other groups, such as 4-4-6 or 4-5-5, isn't counted, since tills'
 * and invoices' rows have them too, nor one of three groups of four, which phone numbers have, nor one with other marks
 * between its groups, a letter read for a digit, or a line break in it.
 */
export function findNumberShapes(text: string): number {
  const rest = text.replace(IBAN, " ");
  return numbersIn(rest) || numbersIn(withEvenGaps(rest));
}

function numbersIn(text: string): number {
  const labelled = text.match(LABELLED_ACCOUNT)?.length ?? 0;
  const rest = text.replace(LABELLED_ACCOUNT, " ");
  // All but the IDs to step over: an IBAN is among them once its gaps are even.
  const grouped = [...GROUPED, CARD_PLAIN]
    .flatMap((groups) => [...rest.matchAll(groups)])
    .filter((m) => m.groups?.uuid === undefined);
  return labelled + grouped.length + (rest.match(NUMBER_LONG)?.length ?? 0);
}

/** How many bank labels with a value are glued to a number: the check before reading holds a scan with one. A count. */
export function findGluedLabels(text: string): number {
  return LABELLED.flatMap((label) => text.match(new RegExp(GLUED + label.source, label.flags)) ?? []).length;
}

/**
 * How many IBAN shapes, standing as their own word, aren't in capitals. `scrubBankIds` knows only capitals,
 * and its digit rules can take part of such an IBAN and leave the rest, so the check before reading holds
 * a scan with one. A count, never the values.
 */
export function findLowerCaseIbanShapes(text: string): number {
  return text.replace(IBAN, " ").match(IBAN_ANY_CASE)?.length ?? 0;
}

/** True when the whole text is one IBAN in one piece, as the bank's CSV holds it. */
export function isIban(text: string): boolean {
  return IBAN_FIELD.test(text);
}

/** "…0000": the last four characters of an account. */
export function maskAccount(iban: string): string {
  return `…${iban.slice(-4)}`;
}

function maskWholeIbans(text: string): string {
  return text.replace(new RegExp(IBAN_WHOLE, "g"), (iban) => `${iban.slice(0, 2)}…${iban.slice(-4)}`);
}

/**
 * Replaces every IBAN in one piece in a text, in any case, with its first two letters and last four characters:
 * "DE…0000". For a file name: macOS opens the bank's `DE…_EUR_….csv` from a path typed in lower case. A text
 * that still holds an IBAN in lower or mixed case once its capital ones are masked is shown upper-cased and
 * masked as its capital form is; any other text keeps its case.
 */
export function maskIban(text: string): string {
  const masked = maskWholeIbans(text);
  return IBAN_ACCOUNT_ANY_CASE.test(masked) ? maskWholeIbans(masked.toUpperCase()) : masked;
}

/**
 * A bank export's name with any account number masked: its name on screen, in Drive, in the log and in the tool
 * spreadsheet's import record. An account number alone, with no IBAN's letters, is a long run of digits.
 */
export function maskExportName(name: string): string {
  return scrubBankIds(maskIban(name));
}
