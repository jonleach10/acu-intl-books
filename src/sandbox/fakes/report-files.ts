// In-memory fake of the folder this Mac keeps problem reports in: it keeps, refuses and lists as the real one does
// (src/app/server/report-files.ts), and touches no disk.

import type { ReportFiles } from "../../app/server/report-files";

export class FakeReportFiles implements ReportFiles {
  /** Each file's text by its name. */
  readonly files = new Map<string, string>();
  /** Set: saving or reading a file with such a name fails with this code, and so does listing. */
  failing: { name: RegExp; code: string } | null = null;
  /** How many saves were asked for. */
  saves = 0;

  async save(name: string, text: string): Promise<void> {
    this.saves++;
    if (this.failing?.name.test(name)) throw this.failure(this.failing.code);
    const there = this.files.get(name);
    if (there !== undefined && there !== text) throw this.failure("EEXIST");
    this.files.set(name, text);
  }

  async names(): Promise<string[]> {
    if (this.failing !== null) throw this.failure(this.failing.code);
    return [...this.files.keys()];
  }

  async read(name: string): Promise<string | null> {
    if (this.failing?.name.test(name)) throw this.failure(this.failing.code);
    return this.files.get(name) ?? null;
  }

  /** As Node words it: the path is in the message, so a log line that repeats it is caught. */
  private failure(code: string): Error {
    return Object.assign(new Error(`${code}: made up, open '/Users/erika-example/problem-reports'`), { code });
  }
}
