// Properties of the shared reader over several runs of one inbox (#425), whatever fails and when, with new scans
// arriving between the runs: no scan is lost, none is asked about more often than the ticket allows, and up to four
// scans that always fail never keep a good one from being read. A scan is counted as failed for an unavailable Claude
// in one case only, which the ticket accepts: the port reports the outage as that scan failing, on the run's last
// call, with no other failure in a row before it. What each run should count is worked out here from the calls the
// fake Claude got, never from the reader's own result. Synthetic: invented scans and answers, and nothing is sent.

import { describe, expect, it } from "vitest";
import { holdMessage } from "../src/shared/blackout";
import { ClaudeUnavailableError, ScanFailedError } from "../src/shared/reading/ports";
import { readScans } from "../src/shared/reading/read-scans";
import { type Manifest, validateManifest } from "../src/tools/receipts-inbox/manifest";
import { forAllAsync, type Gen } from "./helpers/property";
import { waitsForRealWork } from "./helpers/real-work";

waitsForRealWork("Eight properties, each on 500 drawn inboxes that are read several times over");

/** For each of eight properties: 4,000 inboxes in all, each read several times over. */
const RUNS = 500;
const COULDNT_READ = "Claude couldn't read this scan. Type its vendor, total and date.";
const RECEIPT = "Kaufmuster Markt\nBeleg 0001 vom 18.03.2026\nBrot 2,49\nMilch 1,19\nSumme EUR 26,45\nKartenzahlung";
const INVOICE =
  "Muster Dienste GmbH\nRechnungsnummer 2026-0042\nBeratung eine Stunde 26,45 EUR\nZahlbar bis 31.03.2026";
const GOOD = {
  readable: true,
  vendor: "Kaufmuster",
  amount: "€26.45",
  date: "18.03.2026",
  kind: "receipt",
  paidBy: "transfer",
};

/** How a scan's text comes out: to Claude whole or as text, held, or Drive fails on it. */
type Text = "scan" | "text" | "held" | "drive-down";
/** What asking about it does while Claude is available. */
type Reply = "good" | "unreadable" | "scan-failed";

interface DrawnScan {
  text: Text;
  /** The run it's first in the inbox for, counted from 0. */
  arrives: number;
  /** One per run. */
  replies: Reply[];
}
interface DrawnRun {
  /** Claude is off for the whole run. */
  off: boolean;
  /** From this call of the run on, Claude is unavailable; null: never. */
  downFrom: number | null;
  /** How it shows: its own error, one of neither class, or, as a port may misjudge it, every scan failing. */
  downAs: "unavailable" | "other" | "scan-failed";
  /** The run is stopped before its nth scan; null: never. */
  stopBefore: number | null;
}
interface Drawn {
  scans: DrawnScan[];
  runs: DrawnRun[];
}

function draw(g: Gen): Drawn {
  const runs = g.array(1, 8, (h): DrawnRun => ({
    off: h.bool(0.05),
    downFrom: h.bool(0.3) ? h.int(1, 6) : null,
    downAs: h.pick(["unavailable", "other", "scan-failed"]),
    stopBefore: h.bool(0.15) ? h.int(0, 7) : null,
  }));
  const scans = g.array(0, 10, (h): DrawnScan => {
    const failing = h.pick([0, 0, 0.3, 1, 1]);
    return {
      text: h.pick(["scan", "scan", "scan", "text", "held", "drive-down"]),
      arrives: h.bool(0.7) ? 0 : h.int(0, runs.length - 1),
      replies: runs.map(() => (h.bool(failing) ? "scan-failed" : h.pick(["good", "good", "unreadable"]))),
    };
  });
  return { scans, runs };
}

/**
 * Up to four scans that always fail, among good ones, all of them needing Claude. In some runs Claude becomes
 * unavailable; no run is stopped or off.
 */
function drawFewBad(g: Gen): Drawn {
  const runs = g.array(3, 10, (h): DrawnRun => ({
    off: false,
    downFrom: h.bool(0.3) ? h.int(1, 6) : null,
    downAs: h.pick(["unavailable", "other", "scan-failed"]),
    stopBefore: null,
  }));
  let bad = 0;
  const scans = g.array(1, 10, (h): DrawnScan => {
    const fails = h.bool() && bad++ < 4;
    return {
      text: h.pick(["scan", "text"]),
      arrives: h.bool() ? 0 : h.int(0, runs.length - 1),
      replies: runs.map(() => (fails ? "scan-failed" : h.pick(["good", "good", "unreadable"]))),
    };
  });
  return { scans, runs };
}

interface Call {
  fileId: string;
  /** Sent whole or as text, named as the counts name it. */
  went: "scanRoute" | "textRoute";
  said: "answered" | "scan-failed" | "unavailable";
  /** Claude itself was unavailable at this call, however it showed. */
  down: boolean;
}

/** One run of the reader over the inbox, with the calls the fake Claude got. */
async function runOnce(drawn: Drawn, at: number, manifest: Manifest, failedRuns: ReadonlyMap<string, number>) {
  const plan = drawn.runs[at]!;
  const calls: Call[] = [];
  const saved: Manifest[] = [];
  let current = "";
  let started = 0;
  let stopped = false;
  const scanOf = (fileId: string) => drawn.scans[Number(fileId)]!;
  const ask = async (fileId: string, went: Call["went"]): Promise<unknown> => {
    const down = plan.downFrom !== null && calls.length + 1 >= plan.downFrom;
    const reply = scanOf(fileId).replies[at]!;
    if (down && plan.downAs !== "scan-failed") {
      calls.push({ fileId, went, said: "unavailable", down });
      throw plan.downAs === "unavailable" ? new ClaudeUnavailableError("Over the limit") : new Error("Offline");
    }
    if (down || reply === "scan-failed") {
      calls.push({ fileId, went, said: "scan-failed", down });
      throw new ScanFailedError("No answer");
    }
    calls.push({ fileId, went, said: "answered", down });
    return reply === "good" ? GOOD : { readable: false, reason: "Faded" };
  };
  const result = await readScans(
    manifest,
    manifest.entries,
    {
      textLayer: async (scan) => {
        current = scan.fileId;
        const { text } = scanOf(scan.fileId);
        return text === "scan" ? [RECEIPT] : text === "text" ? [INVOICE] : null;
      },
      ocr: async (scan) => {
        if (scanOf(scan.fileId).text === "drive-down") throw new Error("Drive is down");
        return [""];
      },
      claude: plan.off
        ? null
        : {
            readFile: async (scan) => ask(scan.fileId, "scanRoute"),
            readText: async () => ask(current, "textRoute"),
          },
      save: (m) => void saved.push(structuredClone(m)),
      log: () => {},
      shouldStop: () => {
        stopped = plan.stopBefore !== null && started++ >= plan.stopBefore;
        return stopped;
      },
    },
    failedRuns,
  );
  return { result, calls, stopped, after: saved.at(-1) ?? manifest };
}

type OneRun = Awaited<ReturnType<typeof runOnce>> & {
  before: Manifest;
  failedBefore: ReadonlyMap<string, number>;
};

/** Every run in turn, each given what the one before it saved and gave back, with the scans that arrive added last. */
async function runAll(drawn: Drawn): Promise<OneRun[]> {
  let manifest = validateManifest({ entries: [] });
  let failedRuns: ReadonlyMap<string, number> = new Map();
  const all: OneRun[] = [];
  for (let at = 0; at < drawn.runs.length; at++) {
    const arriving = drawn.scans.flatMap(({ arrives }, i) =>
      arrives === at
        ? [
            {
              fileId: String(i),
              driveName: `Scan ${i}.pdf`,
              md5: `md5-${i}`,
              localPath: `/x/${i}.pdf`,
              status: "new",
              read: null,
            },
          ]
        : [],
    );
    manifest = validateManifest({ entries: [...manifest.entries, ...arriving] });
    const one = await runOnce(drawn, at, manifest, failedRuns);
    all.push({ ...one, before: manifest, failedBefore: failedRuns });
    manifest = one.after;
    failedRuns = one.result.failedRuns;
  }
  return all;
}

const unread = (m: Manifest): string[] => m.entries.filter((e) => e.read === null).map((e) => e.fileId);
const readOf = (m: Manifest, fileId: string) => m.entries.find((e) => e.fileId === fileId)!.read;

/** How many calls in a row had failed on their scan up to and including this one. 0 when this one didn't. */
const failedInARow = (calls: readonly Call[], i: number): number =>
  calls[i]?.said === "scan-failed" ? 1 + failedInARow(calls, i - 1) : 0;

/** This call failed on its scan, was the run's last, and no other failure came in a row before it. */
const failedAloneAtTheEnd = (calls: readonly Call[], i: number): boolean =>
  i === calls.length - 1 && failedInARow(calls, i) === 1;

/**
 * The scans one run should count as failed, from its calls alone: the first call after them that didn't fail on its
 * scan was answered, or the scan failed alone at the end of a run nobody stopped.
 */
const shouldFail = ({ calls, stopped }: OneRun): string[] =>
  calls
    .filter((c, i) => {
      if (c.said !== "scan-failed") return false;
      const next = calls.slice(i).find((later) => later.said !== "scan-failed");
      return next === undefined ? failedAloneAtTheEnd(calls, i) && !stopped : next.said === "answered";
    })
    .map((c) => c.fileId);

describe("readScans over several runs", () => {
  it("counts as failed exactly the scans that failed just before an answer, or alone at the end of a run", async () => {
    await forAllAsync({ seed: 425, runs: RUNS }, draw, async (drawn) => {
      const strikes = new Map<string, number>();
      for (const one of await runAll(drawn)) {
        const expected = shouldFail(one);
        expect(one.result.failed).toEqual(expected);
        for (const c of one.calls) if (c.said === "answered") strikes.delete(c.fileId);
        for (const id of expected) strikes.set(id, (strikes.get(id) ?? 0) + 1);
        expect(new Map(one.result.failedRuns)).toEqual(strikes);
      }
    });
  });

  it("never counts a scan as failed for a call Claude was unavailable at, unless no later call could show it", async () => {
    await forAllAsync({ seed: 426, runs: RUNS }, draw, async (drawn) => {
      for (const { calls, result } of await runAll(drawn)) {
        for (const [i, call] of calls.entries()) {
          if (!call.down) continue;
          // An outage that shows as this scan failing, alone at the run's end: the ticket counts it.
          if (!failedAloneAtTheEnd(calls, i)) expect(result.failed).not.toContain(call.fileId);
        }
      }
    });
  });

  it("with up to four scans that always fail, reads every good scan in the first run Claude is available for, hands each bad one over after three answers behind it, and gives no strike for an outage", async () => {
    let behindFour = 0;
    let handedOver = 0;
    await forAllAsync({ seed: 432, runs: RUNS }, drawFewBad, async (drawn) => {
      const isBad = (id: string) => drawn.scans[Number(id)]!.replies[0] === "scan-failed";
      const answeredBehind = new Map<string, number>();
      for (const { calls, result, after } of await runAll(drawn)) {
        const ids = after.entries.map((e) => e.fileId);
        // No outage in this run: every good scan in the inbox has its reading, wherever the bad ones are.
        if (!calls.some((c) => c.down)) {
          expect(unread(after).filter((id) => !isBad(id))).toEqual([]);
        }
        for (const [i, call] of calls.entries()) {
          if (call.said === "answered" && failedInARow(calls, i - 1) === 4) behindFour++;
          if (call.down && !failedAloneAtTheEnd(calls, i)) expect(result.failed).not.toContain(call.fileId);
          if (isBad(call.fileId) && calls.slice(i).some((c) => c.said === "answered")) {
            answeredBehind.set(call.fileId, (answeredBehind.get(call.fileId) ?? 0) + 1);
          }
        }
        for (const id of ids.filter((x) => isBad(x) && answeredBehind.get(x) === 3)) {
          expect(readOf(after, id)).toEqual({ unreadable: COULDNT_READ });
          handedOver++;
        }
      }
    });
    expect(behindFour).toBeGreaterThan(5);
    expect(handedOver).toBeGreaterThan(25);
  });

  it("counts every ask, answered or not, by the way the scan went", async () => {
    await forAllAsync({ seed: 433, runs: RUNS }, draw, async (drawn) => {
      for (const [at, { calls, result }] of (await runAll(drawn)).entries()) {
        for (const went of ["scanRoute", "textRoute"] as const) {
          const asks = calls.filter((c) => c.went === went);
          const notAnswered = asks.filter((c) => c.said !== "answered").length;
          expect(result.unanswered[went]).toBe(notAnswered);
          // With Claude off nothing is asked, and `counts` says what would go.
          if (!drawn.runs[at]!.off) expect(result.counts[went] + result.unanswered[went]).toBe(asks.length);
        }
      }
    });
  });

  it("asks about a scan at most once a run, never after its third failure or its reading, and stops only once Claude is out", async () => {
    let fives = 0;
    await forAllAsync({ seed: 427, runs: RUNS }, draw, async (drawn) => {
      const failures = new Map<string, number>();
      for (const [at, one] of (await runAll(drawn)).entries()) {
        const asked = one.calls.map((c) => c.fileId);
        expect(new Set(asked).size).toBe(asked.length);
        for (const id of asked) {
          expect(readOf(one.before, id)).toBeNull();
          expect(failures.get(id) ?? 0).toBeLessThan(3);
        }
        const out = one.calls.findIndex((c, i) => c.said === "unavailable" || failedInARow(one.calls, i) === 5);
        if (out !== -1) {
          expect(out).toBe(one.calls.length - 1);
          if (one.calls[out]!.said === "scan-failed") fives++;
        } else if (!one.stopped && !drawn.runs[at]!.off) {
          const needsClaude = (id: string) => ["scan", "text"].includes(drawn.scans[Number(id)]!.text);
          expect(asked).toEqual(unread(one.before).filter(needsClaude));
        }
        for (const id of shouldFail(one)) failures.set(id, (failures.get(id) ?? 0) + 1);
      }
    });
    expect(fives).toBeGreaterThan(25);
  });

  it("loses no scan: each is read, handed to the admin, waiting, or left unread for a reason the run counts", async () => {
    await forAllAsync({ seed: 428, runs: RUNS }, draw, async (drawn) => {
      for (const one of await runAll(drawn)) {
        const { before, after, result, stopped, calls } = one;
        const { counts } = result;
        const waiting = result.waiting.map((w) => w.fileId);
        expect(after.entries.map((e) => e.fileId)).toEqual(before.entries.map((e) => e.fileId));
        expect(new Set(waiting).size).toBe(waiting.length);
        // A scan waits exactly when it needed Claude and is still unread, in the order read.
        const needsClaude = (id: string) => ["scan", "text"].includes(drawn.scans[Number(id)]!.text);
        const left = unread(after).filter(needsClaude);
        if (stopped) expect(left.slice(0, waiting.length)).toEqual(waiting);
        else expect(waiting).toEqual(left);
        // Every scan the run reached has one outcome in the counts.
        const settled = unread(before).length - unread(after).length;
        const reached = settled + waiting.length + counts.waitingDrive;
        if (stopped) expect(reached).toBeLessThanOrEqual(unread(before).length);
        else expect(reached).toBe(unread(before).length);
        for (const c of calls) {
          if (c.said === "answered") expect(readOf(after, c.fileId)).not.toBeNull();
        }
        for (const e of before.entries) if (e.read !== null) expect(readOf(after, e.fileId)).toEqual(e.read);
      }
    });
  });

  it("hands a scan to the admin on its third counted failure, and on no other", async () => {
    let handedOver = 0;
    await forAllAsync({ seed: 429, runs: RUNS }, draw, async (drawn) => {
      for (const one of await runAll(drawn)) {
        for (const id of unread(one.before)) {
          const read = readOf(one.after, id);
          const isThird = shouldFail(one).includes(id) && one.failedBefore.get(id) === 2;
          expect(read !== null && "unreadable" in read && read.unreadable === COULDNT_READ).toBe(isThird);
          if (isThird) handedOver++;
        }
      }
    });
    expect(handedOver).toBeGreaterThan(25);
  });

  it("never sends a held scan, and never counts it as failed", async () => {
    await forAllAsync({ seed: 430, runs: RUNS }, draw, async (drawn) => {
      const held = drawn.scans.flatMap((s, i) => (s.text === "held" ? [String(i)] : []));
      for (const { calls, result, after } of await runAll(drawn)) {
        for (const id of held) {
          expect(calls.map((c) => c.fileId)).not.toContain(id);
          expect(result.failed).not.toContain(id);
          expect(result.failedRuns.has(id)).toBe(false);
          // Not there yet, or not reached yet, or held.
          const read = after.entries.find((e) => e.fileId === id)?.read ?? null;
          if (read !== null) expect(read).toEqual({ unreadable: holdMessage("no-text") });
        }
      }
    });
  });

  it("with one scan that always fails, reads every other scan in the first run and hands that one over in the third", async () => {
    const drawOneBad = (g: Gen) => ({ n: g.int(1, 8), bad: g.int(0, 7), texts: g.array(8, 8, (h) => h.bool()) });
    await forAllAsync({ seed: 431, runs: 100 }, drawOneBad, async ({ n, bad, texts }) => {
      const badAt = bad % n;
      const drawn: Drawn = {
        scans: Array.from({ length: n }, (_, i) => ({
          text: texts[i] ? "scan" : "text",
          arrives: 0,
          replies: Array<Reply>(3).fill(i === badAt ? "scan-failed" : "good"),
        })),
        runs: Array.from({ length: 3 }, () => ({ off: false, downFrom: null, downAs: "other", stopBefore: null })),
      };
      const [first, second, third] = await runAll(drawn);
      expect(unread(first!.after)).toEqual([String(badAt)]);
      expect(unread(second!.after)).toEqual([String(badAt)]);
      expect(readOf(third!.after, String(badAt))).toEqual({ unreadable: COULDNT_READ });
    });
  });
});
