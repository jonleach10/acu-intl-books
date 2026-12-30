// A fake Drive with a batch scan above the receipts inbox, and runs of `runSplit` on it through the real write path,
// each as a run of its own. Every call that would reach Google (Drive's and Sheets', the log's included) goes through
// one gate, which records it and can fail it, before Google does it or after, or let something else happen first.
// Synthetic data only.

import { PDFDocument } from "pdf-lib";
import { type FakePorts, fakePorts } from "../../src/sandbox/fakes/ports";
import type { DriveFile, UploadOptions } from "../../src/shared/google/drive";
import type { Ports } from "../../src/shared/ports";
import { type LoggedPorts, withLog } from "../../src/shared/write-path/run";
import { runSplit, type SplitOptions } from "../../src/tools/receipts-inbox/split";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, logRows, toolSpreadsheetIn } from "./log-rows";

export const YEAR = "2026 Demo Finances";
export const PARENT_PATH = [YEAR, "Demo scans"];
export const INBOX_PATH = [...PARENT_PATH, "Split"];

/** A PDF whose page n is `first` + n wide, so a page can be told by its content. */
export async function pdfOf(pages: number, first = 100): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 1; i <= pages; i++) doc.addPage([first + i, 200]);
  return doc.save();
}

/** Called before each call to Google, with its number from 1; `done` makes the call. */
export type Gate = (call: string, n: number, done: () => Promise<unknown>) => Promise<unknown>;

export interface SplitRun {
  /** What `runSplit` gave, or what it threw. */
  result?: Awaited<ReturnType<typeof runSplit>>;
  error?: Error;
  /** Every call to Google, as "drive.upload" or "sheets.readCells". */
  calls: string[];
  lines: string[];
}

export class SplitWorld {
  private runs = 0;

  private constructor(
    readonly fakes: FakePorts,
    readonly toolFolder: string,
    readonly inbox: string,
    readonly parent: string,
    private readonly context: ReturnType<typeof demoContext>,
  ) {}

  static async make(): Promise<SplitWorld> {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    const inbox = fakes.drive.addPath(INBOX_PATH);
    const parent = fakes.drive.addPath(PARENT_PATH);
    const context = demoContext(tool, { via: "CLI receipts-inbox split", why: "Split a batch scan" });
    return new SplitWorld(fakes, toolFolder, inbox, parent, context);
  }

  /** A batch scan above the inbox. */
  async batch(name: string, pages: number, opts: { id?: string; first?: number } = {}): Promise<DriveFile> {
    const bytes = await pdfOf(pages, opts.first);
    const file = this.fakes.drive.putFile(this.parent, name, bytes);
    if (opts.id !== undefined) {
      this.fakes.drive.bytes.set(opts.id, bytes);
      file.id = opts.id;
    }
    return file;
  }

  /** Makes the year's log, as the first run of a year does before its first step. */
  async makeLog(): Promise<void> {
    await this.openRun().logged.start();
  }

  /** A run's logged ports, and the calls to Google it has made so far. */
  openRun(gate: Gate = (_c, _n, done) => done()): { logged: LoggedPorts; calls: string[] } {
    const calls: string[] = [];
    const gated = <T extends object>(what: string, port: T): T =>
      new Proxy(port, {
        get: (target, key) => {
          const member = Reflect.get(target, key, target) as unknown;
          if (typeof member !== "function") return member;
          return (...args: unknown[]) => {
            calls.push(`${what}.${String(key)}`);
            return gate(calls.at(-1)!, calls.length, async () => {
              const answer = await (member as (...a: unknown[]) => unknown).apply(target, args);
              // Google gives a copy: what happens to a file later doesn't change an answer already given.
              return what === "drive" ? structuredClone(answer) : answer;
            });
          };
        },
      });
    const ports: Ports = {
      ...this.fakes,
      openDrive: async () => gated("drive", this.fakes.drive),
      openSheets: async (target) => gated("sheets", this.fakes.sheet(target.id)),
    };
    return { logged: withLog(ports, { ...this.context, run: `20261114-15200${++this.runs}-a1b2c3` }), calls };
  }

  /**
   * One split, in a run of its own unless it is given one. A gate that throws ends it there, as a stop or a lost
   * connection would.
   */
  async split(
    opts: Partial<SplitOptions> & { name: string },
    gate?: Gate,
    { logged, calls } = this.openRun(gate),
  ): Promise<SplitRun> {
    const { disk } = this.fakes;
    const lines: string[] = [];
    try {
      const result = await runSplit(
        {
          drive: await logged.openDrive(),
          readFile: disk.readFile,
          writeFile: disk.writeFile,
          makeDir: disk.makeDir,
          now: this.fakes.now,
          log: (line) => void lines.push(line),
          keys: logged,
        },
        { dryRun: false, inboxPath: INBOX_PATH, localDir: "/demo/scans", ...opts },
      );
      return { result, calls, lines };
    } catch (err) {
      return { error: err as Error, calls, lines };
    }
  }

  /** The files in a folder, by name. */
  names(folderId: string = this.inbox): string[] {
    return this.fakes.drive.files.filter((f) => f.folderId === folderId).map((f) => f.name);
  }

  /** The uploads as Drive got them, without what is in them. */
  uploads(): UploadOptions[] {
    return this.fakes.drive.uploads;
  }

  /** How wide a file's one page is: which page of which batch it is, whatever it's called. */
  async width(fileId: string): Promise<number> {
    const doc = await PDFDocument.load(this.fakes.drive.bytes.get(fileId)!);
    return doc.getPage(0).getWidth();
  }

  logRows(): Promise<Record<string, string>[]> {
    return logRows(this.fakes, this.toolFolder);
  }
}
