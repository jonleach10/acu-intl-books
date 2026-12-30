// Record and replay at the AmazonPort, so a run can be repeated on real Amazon data without Amazon.
//
// recordingPort(inner, dir, fs) wraps the live port and saves every successful call under <dir>.
// replayPort(dir, fs) answers the same calls from <dir> and never opens the browser.
//
// Recording format (version 1). All JSON files carry "version": 1.
//   transactions-YYYY-MM-DD.json  { version, call: "collectTransactions", since, transactions }
//       One file per distinct `since`. Replay uses the latest recording whose `since` is on or
//       before the asked date and keeps the transactions dated on or after the asked date.
//   orders-<orderId>.json         { version, call: "loadOrderDocuments", orderId, documents }
//   summary-<orderId>.json        { version, call: "downloadSummary", orderId, document }
//       A document is a LoadedDocument with `localPath` replaced by `file`: a path relative to <dir>
//       ("documents/<orderId>__<docId>.pdf") or null for a listed summary that was not downloaded.
//   documents/                    the downloaded PDFs, copied byte for byte (their md5 is in the JSON).
// A call that threw is not recorded. A replayed call with no recording throws ReplayMissingError.

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { type CalendarDate, compareDates, formatDate } from "../../shared/dates";
import type { AmazonTransaction } from "./amazon/transactions";
import type { AmazonPort, LoadedDocument } from "./run";

export const RECORDING_VERSION = 1;

/** The small slice of the file system the ports use. */
export interface ReplayFs {
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array | string): Promise<void>;
  mkdir(path: string): Promise<void>;
  /** Names in a directory; empty if it does not exist. */
  readdir(path: string): Promise<string[]>;
}

export const nodeReplayFs: ReplayFs = {
  readFile: (path) => readFile(path),
  writeFile: (path, data) => writeFile(path, data),
  mkdir: async (path) => void (await mkdir(path, { recursive: true })),
  readdir: async (path) => {
    try {
      return await readdir(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  },
};

/** A replayed call with nothing recorded for it. */
export class ReplayMissingError extends Error {
  constructor(call: string, argument: string, dir: string) {
    super(`No recording for ${call}(${argument}) in ${dir}. Record it first.`);
    this.name = "ReplayMissingError";
  }
}

interface StoredDocument extends Omit<LoadedDocument, "localPath"> {
  file: string | null;
}

const safe = (text: string): string => text.replace(/[^A-Za-z0-9-]/g, "_");
const isoDate = ({ year, month, day }: CalendarDate): string =>
  `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
const parseIso = (name: string): CalendarDate | null => {
  const m = /^transactions-(\d{4})-(\d{2})-(\d{2})\.json$/.exec(name);
  return m ? { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) } : null;
};

export function recordingPort(inner: AmazonPort, dir: string, fs: ReplayFs): AmazonPort {
  const save = async (name: string, body: object): Promise<void> => {
    await fs.mkdir(dir);
    await fs.writeFile(join(dir, name), JSON.stringify({ version: RECORDING_VERSION, ...body }, null, 2));
  };

  const store = async (doc: LoadedDocument): Promise<StoredDocument> => {
    const { localPath, ...rest } = doc;
    if (localPath === null) return { ...rest, file: null };
    const file = `documents/${safe(doc.orderId)}__${safe(doc.id)}.pdf`;
    await fs.mkdir(join(dir, "documents"));
    await fs.writeFile(join(dir, file), await fs.readFile(localPath));
    return { ...rest, file };
  };

  return {
    async collectTransactions(since) {
      const transactions = await inner.collectTransactions(since);
      await save(`transactions-${isoDate(since)}.json`, { call: "collectTransactions", since, transactions });
      return transactions;
    },
    async loadOrderDocuments(orderId) {
      const documents = await inner.loadOrderDocuments(orderId);
      await save(`orders-${safe(orderId)}.json`, { call: "loadOrderDocuments", orderId, documents: await Promise.all(documents.map(store)) });
      return documents;
    },
    async downloadSummary(orderId) {
      const document = await inner.downloadSummary(orderId);
      await save(`summary-${safe(orderId)}.json`, { call: "downloadSummary", orderId, document: await store(document) });
      return document;
    },
  };
}

export function replayPort(dir: string, fs: ReplayFs): AmazonPort {
  const load = async <T>(name: string, call: string, argument: string): Promise<T> => {
    if (!(await fs.readdir(dir)).includes(name)) throw new ReplayMissingError(call, argument, dir);
    const json = JSON.parse(new TextDecoder().decode(await fs.readFile(join(dir, name)))) as { version?: number } & T;
    if (json.version !== RECORDING_VERSION) throw new Error(`${join(dir, name)}: recording version ${String(json.version)}, expected ${RECORDING_VERSION}.`);
    return json;
  };

  const restore = ({ file, ...rest }: StoredDocument): LoadedDocument => ({
    ...rest,
    localPath: file === null ? null : isAbsolute(file) ? file : join(dir, file),
  });

  return {
    async collectTransactions(since) {
      const usable = (await fs.readdir(dir))
        .map((name) => ({ name, date: parseIso(name) }))
        .filter((f): f is { name: string; date: CalendarDate } => f.date !== null && compareDates(f.date, since) <= 0)
        .sort((a, b) => compareDates(b.date, a.date));
      const best = usable[0];
      if (!best) throw new ReplayMissingError("collectTransactions", formatDate(since), dir);
      const rec = await load<{ transactions: AmazonTransaction[] }>(best.name, "collectTransactions", formatDate(since));
      return rec.transactions.filter((t) => compareDates(t.date, since) >= 0);
    },
    async loadOrderDocuments(orderId) {
      const rec = await load<{ documents: StoredDocument[] }>(`orders-${safe(orderId)}.json`, "loadOrderDocuments", orderId);
      return rec.documents.map(restore);
    },
    async downloadSummary(orderId) {
      const rec = await load<{ document: StoredDocument }>(`summary-${safe(orderId)}.json`, "downloadSummary", orderId);
      return restore(rec.document);
    },
  };
}
