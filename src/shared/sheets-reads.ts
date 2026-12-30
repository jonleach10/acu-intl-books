// How many reads of Google Sheets this process has sent in the last minute. Google allows a person 60 a minute, and every read
// passes `Sheets.call` (google/sheets.ts), which counts it here. A second Mac of the same person's shares that limit unseen.

import { type Clock, realClock } from "./clock";

/** What Google allows one person in a minute. */
export const READS_A_MINUTE = 60;
const MINUTE_MS = 60_000;

export class SheetsReads {
  /** When each was sent, the oldest first. */
  private sent: number[] = [];

  constructor(private readonly clock: Pick<Clock, "now"> = realClock) {}

  /** A read is being sent. One that Google refuses for its limit counts too. */
  count(): void {
    this.sent = [...this.lastMinutes(), this.now()];
  }

  /** How long until at most `most` of them are less than a minute old; 0 when that is so now. */
  msUntil(most: number): number {
    const sent = this.lastMinutes();
    const over = sent.length - most;
    return over <= 0 ? 0 : sent[over - 1]! + MINUTE_MS - this.now();
  }

  private lastMinutes(): number[] {
    const now = this.now();
    // A time still to come is from before the Mac's clock was set back, and would hold the line for as long.
    return this.sent.filter((at) => at > now - MINUTE_MS && at <= now);
  }

  private now(): number {
    return this.clock.now().getTime();
  }
}

/** This process's own. */
export const sheetsReads = new SheetsReads();
