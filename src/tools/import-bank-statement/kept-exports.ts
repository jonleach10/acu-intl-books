// What the bank said of a payment, from its exports that the import keeps in Drive (keep-export.ts): who was paid, the
// purpose, the reference and a foreign amount. It only reads.
//
// An export holds bank identifiers, which may sit in Drive and in the finance sheet only (ADR 0002). So an export goes from
// Drive to memory, never by the disk, and what is kept of it there is what `BankBooking` has, never its account number. A
// purpose can still hold somebody's: whoever gets a booking looks for it in a receipt, and shows, stores and logs none.
//
// It never throws: without an export, fewer receipts get their line suggested.

import { bankStatementsPath, type DriveTarget } from "../../shared/config";
import { type CalendarDate, formatDate } from "../../shared/dates";
import { FileTooLargeError } from "../../shared/drive-bytes";
import type { DriveFile } from "../../shared/google/drive";
import type { DrivePorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { type BankRow, detectFormat, FORMATS, type PurchasedAt, type RowKind } from "./bank-format";
import type { LineBooking } from "../../shared/rules/match";

/** One booked payment, in the bank's own words. */
export interface BankBooking {
  booked: CalendarDate;
  /** Without its sign. */
  amountCents: number;
  /** The bank's name for who was paid. */
  counterparty: string;
  /** The purpose and the reference, those there are. */
  texts: readonly string[];
  /** In hundredths; null for a payment in euros. */
  foreignCents: number | null;
  purchasedAt: PurchasedAt | null;
  /** How it was paid, as the bank has it. */
  kind: RowKind;
  isMoneyIn: boolean;
}

export interface BankBookings {
  /**
   * Every booking of the exports kept for these years, each once. `isWhole` is false when Drive didn't give them all, so
   * that another time there may be more. It never throws.
   */
  of(years: { first: number; last: number }): Promise<{ bookings: BankBooking[]; isWhole: boolean }>;
}

type Years = Parameters<BankBookings["of"]>[0];

/** A cash withdrawal, and the card fee the bank names in its amount: 0 when it names none, null when not all of it can be read. */
export interface CashBooking extends Pick<BankBooking, "booked" | "amountCents"> {
  feeCents: number | null;
}

/** One booking, as the receipts look at it and as the vendor rules do. */
interface Kept {
  booking: BankBooking;
  forRules: LineBooking;
  /** Null for another kind of payment. */
  cash: Pick<CashBooking, "feeCents"> | null;
}

/** As the app takes a file from the admin. */
const MAX_BYTES = 5_000_000;

/** Keep one for a whole run, and one for the app's pages: it reads each export once. */
export class KeptExports implements BankBookings {
  /** What each export says, by its checksum. */
  private readonly read = new Map<string, Promise<Kept[] | null>>();
  /** Each year's folder, once it is there. */
  private readonly folders = new Map<number, string>();

  constructor(
    private drive: Pick<DrivePorts, "driveId" | "findFolder" | "listFiles" | "readBytes">,
    private readonly opts: { program: Program; target: DriveTarget },
  ) {}

  /** Reads on through this Drive, as after a new sign-in. What was read stays. */
  through(drive: KeptExports["drive"]): void {
    this.drive = drive;
  }

  async of(years: Years): ReturnType<BankBookings["of"]> {
    const { found, isWhole } = await this.all(years);
    return { bookings: found.map((k) => k.booking), isWhole };
  }

  /** The same bookings as the vendor rules look at them, with their sign. It never throws. */
  async forRules(years: Years): Promise<{ bookings: LineBooking[]; isWhole: boolean }> {
    const { found, isWhole } = await this.all(years);
    return { bookings: found.map((k) => k.forRules), isWhole };
  }

  /** The cash withdrawals among them, with nothing of the bank's text. It never throws. */
  async withdrawals(years: Years): Promise<{ bookings: CashBooking[]; isWhole: boolean }> {
    const { found, isWhole } = await this.all(years);
    const bookings = found.flatMap(({ booking: { booked, amountCents }, cash }) =>
      cash === null ? [] : [{ booked, amountCents, ...cash }],
    );
    return { bookings, isWhole };
  }

  private async all({ first, last }: Years): Promise<{ found: Kept[]; isWhole: boolean }> {
    const files: DriveFile[] = [];
    let isWhole = true;
    try {
      for (let year = first; year <= last; year++) files.push(...(await this.filesOf(year)));
    } catch {
      isWhole = false;
    }
    const found = new Map<string, Kept[]>();
    // In one order, so that the same exports always give the same.
    files.sort((a, b) => (a.id < b.id ? -1 : 1));
    // Side by side: there's one more with each import, and each takes Drive about a second.
    for (const read of await Promise.all(files.map((file) => this.bookingsIn(file)))) {
      if (read === null) isWhole = false;
      // Two exports can overlap, so the one with the most bookings of a day and an amount has them all.
      const its = Map.groupBy(read ?? [], (k) => paymentKey(k.booking));
      for (const [key, bookings] of its) if (bookings.length > (found.get(key)?.length ?? 0)) found.set(key, bookings);
    }
    return { found: [...found.values()].flat(), isWhole };
  }

  private async filesOf(year: number): Promise<DriveFile[]> {
    const folder = this.folders.get(year) ?? (await this.folderOf(year));
    if (folder === null) return [];
    this.folders.set(year, folder);
    return (await this.drive.listFiles(folder)).filter(
      (f) => f.md5Checksum !== undefined && (f.mimeType === "text/csv" || /\.csv$/i.test(f.name)),
    );
  }

  private async folderOf(year: number): Promise<string | null> {
    const { program, target } = this.opts;
    if (!program.bankStatementsFolder) return null;
    let folder: string | null = this.drive.driveId;
    for (const name of bankStatementsPath(program, target, year, program.bankStatementsFolder)) {
      folder = await this.drive.findFolder(folder, name);
      if (folder === null) return null;
    }
    return folder;
  }

  /** Null when Drive didn't give the file. */
  private bookingsIn({ id, md5Checksum }: DriveFile): Promise<Kept[] | null> {
    const md5 = md5Checksum!;
    let reading = this.read.get(md5);
    if (reading === undefined) {
      reading = this.drive.readBytes(id, MAX_BYTES).then(
        (bytes) => bookingsOf(bytes, this.opts.program),
        (err: unknown) => {
          // Larger than any export, so it is none.
          if (err instanceof FileTooLargeError) return [];
          this.read.delete(md5);
          return null;
        },
      );
      this.read.set(md5, reading);
    }
    return reading;
  }
}

/** None for a file that isn't an export of the program's bank. */
function bookingsOf(bytes: Uint8Array, { bankFormat }: Program): Kept[] {
  try {
    const text = new TextDecoder().decode(bytes);
    const format = detectFormat(
      text,
      FORMATS.filter((f) => f.id === bankFormat),
    );
    return format.parse(text).booked.map((row) => ({
      booking: bookingOf(row),
      forRules: forRulesOf(row),
      cash:
        row.kind === "cash" && row.amountCents < 0
          ? { feeCents: row.cashFeeNotRead ? null : (row.cashFeeCents ?? 0) }
          : null,
    }));
  } catch {
    return [];
  }
}

function forRulesOf({ counterparty, amountCents, bookingDate, kind, purpose, identityText }: BankRow): LineBooking {
  return { counterparty, amountCents, bookingDate, kind, purpose, identityText };
}

function bookingOf(row: BankRow): BankBooking {
  return {
    booked: row.bookingDate,
    amountCents: Math.abs(row.amountCents),
    counterparty: row.counterparty,
    texts: [row.purpose, row.sepaReference].filter((text) => text !== null),
    // The format gives it with two decimals and a point.
    foreignCents: row.foreign && Number(row.foreign.amount.replace(".", "")),
    purchasedAt: row.purchasedAt,
    kind: row.kind,
    isMoneyIn: row.amountCents > 0,
  };
}

/** What a booking and its bank line in the sheet share. */
export const paymentKey = ({ booked, amountCents }: Pick<BankBooking, "booked" | "amountCents">): string =>
  `${formatDate(booked)}|${amountCents}`;
