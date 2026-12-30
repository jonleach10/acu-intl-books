// Tests record and replay at the Amazon port: what a recording port saves is what a replay port gives
// back, PDFs included. Synthetic data only; the fs is a real temp directory.

import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CalendarDate } from "../src/shared/dates";
import type { AmazonTransaction } from "../src/tools/amazon-receipts/amazon/transactions";
import {
  nodeReplayFs,
  recordingPort,
  ReplayMissingError,
  replayPort,
} from "../src/tools/amazon-receipts/replay-port";
import type { AmazonPort, LoadedDocument } from "../src/tools/amazon-receipts/run";

const O1 = "302-0000000-0000001";
const O2 = "302-0000000-0000002";
const D01 = "D01-0000000-0000009";
const md5 = (bytes: Uint8Array): string => createHash("md5").update(bytes).digest("hex");
const date = (month: number, day: number): CalendarDate => ({ year: 2026, month, day });

function tx(month: number, day: number, cents: number, orderIds: string[]): AmazonTransaction {
  return { date: date(month, day), amountCents: -cents, kind: "charge", orderIds, descriptor: "Amazon.de", paymentMethod: "Test card" };
}

let work: string;
beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), "amazon-replay-"));
});
afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

/** An inner port that reads its PDFs from real files in the temp dir. */
async function innerPort(calls: string[]): Promise<AmazonPort> {
  const pdf = (name: string, text: string): Promise<string> => {
    const p = join(work, name);
    return writeFile(p, text).then(() => p);
  };
  const invoice = await pdf("inv.pdf", "%PDF invoice bytes");
  const summary = await pdf("sum.pdf", "%PDF summary bytes");
  return {
    async collectTransactions(since) {
      calls.push(`collect ${since.month}`);
      return [tx(6, 20, 1000, [O1]), tx(7, 8, 8316, [O1, O2]), tx(7, 15, 500, [D01])].filter((t) => t.date.month >= since.month);
    },
    async loadOrderDocuments(orderId) {
      calls.push(`load ${orderId}`);
      return [
        { id: "doc-a", orderId, kind: "invoice", totalCents: 8316, localPath: invoice, md5: md5(Buffer.from("%PDF invoice bytes")) },
        { id: "order-summary", orderId, kind: "order-summary", totalCents: null, localPath: null },
      ] satisfies LoadedDocument[];
    },
    async downloadSummary(orderId) {
      calls.push(`summary ${orderId}`);
      return { id: "doc-s", orderId, kind: "order-summary", totalCents: 500, localPath: summary, md5: md5(Buffer.from("%PDF summary bytes")) };
    },
  };
}

describe("record then replay", () => {
  it("gives the same results for all three calls, PDFs included", async () => {
    const calls: string[] = [];
    const dir = join(work, "rec");
    const recording = recordingPort(await innerPort(calls), dir, nodeReplayFs);
    const since = date(6, 1);
    const txs = await recording.collectTransactions(since);
    const docs = await recording.loadOrderDocuments(O1);
    const summary = await recording.downloadSummary(D01);
    expect(calls).toEqual(["collect 6", `load ${O1}`, `summary ${D01}`]);

    const replay = replayPort(dir, nodeReplayFs);
    expect(await replay.collectTransactions(since)).toEqual(txs);

    const replayed = await replay.loadOrderDocuments(O1);
    expect(replayed).toHaveLength(2);
    expect(replayed[1]).toEqual(docs[1]);
    expect(replayed[0]).toMatchObject({ id: "doc-a", orderId: O1, kind: "invoice", totalCents: 8316, md5: docs[0]!.md5 });
    expect(replayed[0]!.localPath).toContain(join(dir, "documents"));
    expect(md5(await readFile(replayed[0]!.localPath!))).toBe(docs[0]!.md5);

    const replayedSummary = await replay.downloadSummary(D01);
    expect(replayedSummary).toMatchObject({ id: "doc-s", totalCents: 500, md5: summary.md5 });
    expect(md5(await readFile(replayedSummary.localPath!))).toBe(summary.md5);
  });

  it("writes versioned JSON and copies PDFs into documents/", async () => {
    const dir = join(work, "rec");
    const recording = recordingPort(await innerPort([]), dir, nodeReplayFs);
    await recording.downloadSummary(D01);
    const json = JSON.parse(await readFile(join(dir, `summary-${D01}.json`), "utf8")) as { version: number; document: { file: string } };
    expect(json.version).toBe(1);
    expect(json.document.file).toMatch(/^documents\/.+\.pdf$/);
    expect(md5(await readFile(join(dir, json.document.file)))).toBe(md5(Buffer.from("%PDF summary bytes")));
  });

  it("does not record a call that failed", async () => {
    const dir = join(work, "rec");
    const failing: AmazonPort = { ...(await innerPort([])), loadOrderDocuments: () => Promise.reject(new Error("boom")) };
    await expect(recordingPort(failing, dir, nodeReplayFs).loadOrderDocuments(O1)).rejects.toThrow("boom");
    await expect(replayPort(dir, nodeReplayFs).loadOrderDocuments(O1)).rejects.toBeInstanceOf(ReplayMissingError);
  });
});

describe("replay without a recording", () => {
  it("throws an error that names the call and its argument", async () => {
    const dir = join(work, "rec");
    await recordingPort(await innerPort([]), dir, nodeReplayFs).loadOrderDocuments(O1);
    const replay = replayPort(dir, nodeReplayFs);
    await expect(replay.loadOrderDocuments(O2)).rejects.toThrow(`No recording for loadOrderDocuments(${O2}) in ${dir}. Record it first.`);
    await expect(replay.downloadSummary(D01)).rejects.toThrow(`downloadSummary(${D01})`);
    await expect(replay.downloadSummary(D01)).rejects.toBeInstanceOf(ReplayMissingError);
    await expect(replay.collectTransactions(date(6, 1))).rejects.toThrow("collectTransactions(01.06.2026)");
  });
});

describe("collectTransactions since filter", () => {
  it("answers a later since from an earlier recording, filtered to the asked date", async () => {
    const dir = join(work, "rec");
    await recordingPort(await innerPort([]), dir, nodeReplayFs).collectTransactions(date(6, 1));
    const replay = replayPort(dir, nodeReplayFs);
    const got = await replay.collectTransactions(date(7, 8));
    expect(got.map((t) => t.date)).toEqual([date(7, 8), date(7, 15)]);
  });

  it("refuses an earlier since than anything recorded", async () => {
    const dir = join(work, "rec");
    await recordingPort(await innerPort([]), dir, nodeReplayFs).collectTransactions(date(7, 1));
    await expect(replayPort(dir, nodeReplayFs).collectTransactions(date(6, 1))).rejects.toBeInstanceOf(ReplayMissingError);
  });

  it("uses the latest usable recording when there are several", async () => {
    const dir = join(work, "rec");
    const rec = recordingPort(await innerPort([]), dir, nodeReplayFs);
    await rec.collectTransactions(date(6, 1));
    await rec.collectTransactions(date(7, 1));
    const got = await replayPort(dir, nodeReplayFs).collectTransactions(date(7, 9));
    expect(got.map((t) => t.date)).toEqual([date(7, 15)]);
  });
});
