// The bank's bookings that a Missing Receipt Form goes by, from the exports the import keeps in Drive (kept-exports.ts). It
// only reads.

import type { DriveTarget } from "../../shared/config";
import type { Ports } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { type BankBooking, KeptExports } from "../import-bank-statement/kept-exports";
import type { FormBooking } from "./form-plan";
import type { InboxSheetRow } from "./rows";

type ExportsDrive = ConstructorParameters<typeof KeptExports>[0];

/** Keep one for as long as the app is open: it reads each export once. */
export class FormBookings {
  private drive: ExportsDrive | null = null;
  private kept: { program: Program; exports: KeptExports } | null = null;

  /**
   * What gives the bookings that may be a line's, for one request: the exports are listed once for all lines of a year.
   * An export that Drive doesn't give costs its bookings and nothing more.
   */
  async on(
    ports: Pick<Ports, "openDrive">,
    { program, target }: { program: Program; target: DriveTarget },
  ): Promise<(line: InboxSheetRow) => Promise<readonly FormBooking[]>> {
    // The newest request's: the sign-in of an earlier one may be gone.
    this.drive = await ports.openDrive();
    if (this.kept?.program !== program) this.kept = { program, exports: this.exportsOf(program, target) };
    const { exports } = this.kept;
    const years = new Map<number, Promise<FormBooking[]>>();
    return async ({ date }) => {
      if (date === null) return [];
      const { year } = date;
      // An export is kept in the year of its last day, so December's lines may be in the next year's folder.
      const booked =
        years.get(year) ?? exports.of({ first: year, last: year + 1 }).then(({ bookings }) => bookings.map(asForm));
      years.set(year, booked);
      return booked;
    };
  }

  private exportsOf(program: Program, target: DriveTarget): KeptExports {
    const drive: ExportsDrive = {
      driveId: this.drive!.driveId,
      findFolder: (parentId, name) => this.drive!.findFolder(parentId, name),
      listFiles: (folderId) => this.drive!.listFiles(folderId),
      readBytes: (fileId, limit) => this.drive!.readBytes(fileId, limit),
    };
    return new KeptExports(drive, { program, target });
  }
}

const asForm = ({ booked, amountCents, isMoneyIn, kind, counterparty, purchasedAt }: BankBooking): FormBooking => ({
  bookingDate: booked,
  amountCents: isMoneyIn ? amountCents : -amountCents,
  kind,
  counterparty,
  purchasedAt,
});
