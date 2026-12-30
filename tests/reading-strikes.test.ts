// A scan Claude can't answer doesn't stop the scans after it (#425): the next answer shows that the scans before it
// failed, five failures in a row mean Claude is unavailable, and a scan that fails for the third run goes to the
// admin. Fakes only; synthetic values only. The properties over drawn runs are in property-scan-strikes.test.ts.

import { describe, expect, it } from "vitest";
import { CLAUDE_TEXT } from "../src/shared/reading/claude-status";
import { ClaudeUnavailableError, type ReaderPorts, ScanFailedError } from "../src/shared/reading/ports";
import { readScans } from "../src/shared/reading/read-scans";
import { type Manifest, validateManifest } from "../src/tools/receipts-inbox/manifest";

const entry = (fileId: string) => ({
  fileId,
  driveName: `Scan ${fileId}.pdf`,
  md5: `md5-${fileId}`,
  localPath: `/x/${fileId}.pdf`,
  status: "new",
  read: null,
});
const manifestOf = (ids: string): Manifest => validateManifest({ entries: [...ids].map(entry) });

/** A good answer, and the same as the manifest stores it. The vendor is invented. */
const good = {
  readable: true,
  vendor: "Kaufmuster",
  amount: "€26.45",
  date: "18.03.2026",
  kind: "receipt",
  paidBy: "transfer",
};
const stored = { vendor: "Kaufmuster", amount: "€26.45", date: "18.03.2026", kind: "receipt", paidBy: "transfer" };
const COULDNT_READ = { unreadable: "Claude couldn't read this scan. Type its vendor, total and date." };

/** A till receipt's text: it goes to Claude as the scan itself. Synthetic. */
const RECEIPT = "Kaufmuster Markt\nBeleg 0001 vom 18.03.2026\nBrot 2,49\nMilch 1,19\nSumme EUR 26,45\nKartenzahlung";
/** An invoice's text: it goes to Claude as cleaned text. Synthetic. */
const INVOICE =
  "Muster Dienste GmbH\nRechnungsnummer 2026-0042\nBeratung eine Stunde 26,45 EUR\nZahlbar bis 31.03.2026";

const bad = () => new ScanFailedError("The answer wasn't JSON");
const unavailable = () => new ClaudeUnavailableError("Not logged in");

/**
 * Fake ports. A scan with no answer named reads well; an Error is thrown; "held" has no usable text. The scans in
 * `asText` go to Claude as text, every other one whole.
 */
function fake(answers: Record<string, unknown> = {}, over: Partial<ReaderPorts> = {}, asText = "") {
  const asked: string[] = [];
  const saved: Manifest[] = [];
  const logged: string[] = [];
  let current = "";
  const answer = (fileId: string): unknown => {
    asked.push(fileId);
    const a = answers[fileId] ?? good;
    if (a instanceof Error) throw a;
    return a;
  };
  const ports: ReaderPorts = {
    textLayer: async (scan) => {
      current = scan.fileId;
      if (answers[scan.fileId] === "held") return null;
      return [asText.includes(scan.fileId) ? INVOICE : RECEIPT];
    },
    ocr: async () => [""],
    claude: { readFile: async (scan) => answer(scan.fileId), readText: async () => answer(current) },
    save: (manifest) => void saved.push(structuredClone(manifest)),
    log: (line) => void logged.push(line),
    ...over,
  };
  return { ports, asked, saved, logged };
}

const run = (ids: string, ports: ReaderPorts, failedRuns?: ReadonlyMap<string, number>) => {
  const manifest = manifestOf(ids);
  return readScans(manifest, manifest.entries, ports, failedRuns);
};
/** The readings last saved, by file ID. */
const readsOf = (saved: Manifest[]) => Object.fromEntries((saved.at(-1)?.entries ?? []).map((e) => [e.fileId, e.read]));

describe("readScans: one scan fails", () => {
  it("tries the next scan, and when that works counts only the first as failed and reads the rest", async () => {
    const { ports, asked, saved } = fake({ a: bad() });
    const result = await run("abc", ports);

    expect(asked).toEqual(["a", "b", "c"]);
    expect(result.failed).toEqual(["a"]);
    expect(result.failedRuns).toEqual(new Map([["a", 1]]));
    expect(result.waiting).toEqual([{ fileId: "a", why: "claude-failed" }]);
    expect(result.counts).toMatchObject({ scanRoute: 2, waitingClaude: 1, unreadable: 0 });
    expect(readsOf(saved)).toEqual({ a: null, b: stored, c: stored });
  });

  it("counts each of two failed scans when a scan between them works", async () => {
    const { ports, asked } = fake({ a: bad(), c: bad() });
    const { failed, waiting } = await run("abcd", ports);
    expect(asked).toEqual(["a", "b", "c", "d"]);
    expect(failed).toEqual(["a", "c"]);
    expect(waiting.map((w) => w.fileId)).toEqual(["a", "c"]);
  });

  it("takes the next scan that needs Claude as the try, not a held one, whichever way it goes to Claude", async () => {
    const { ports, asked, saved } = fake({ a: bad(), b: "held" }, {}, "c");
    const { failed, counts } = await run("abc", ports);
    expect(asked).toEqual(["a", "c"]);
    expect(failed).toEqual(["a"]);
    expect(counts).toMatchObject({ heldNoText: 1, textRoute: 1 });
    expect(readsOf(saved)).toMatchObject({ a: null, c: stored });
  });

  it("takes an answer that the scan is unreadable as Claude working", async () => {
    const { ports } = fake({ a: bad(), b: { readable: false, reason: "Faded, no total" } });
    const { failed, counts } = await run("ab", ports);
    expect(failed).toEqual(["a"]);
    expect(counts).toMatchObject({ scanRoute: 1, unreadable: 1, waitingClaude: 1 });
  });

  it("counts it as failed when it's the last scan", async () => {
    const { ports } = fake({ b: bad() });
    const { failed, waiting } = await run("ab", ports);
    expect(failed).toEqual(["b"]);
    expect(waiting).toEqual([{ fileId: "b", why: "claude-failed" }]);
  });

  it("counts it as failed when only held scans come after it", async () => {
    const { ports } = fake({ a: bad(), b: "held" });
    expect((await run("ab", ports)).failed).toEqual(["a"]);
  });

  it("doesn't count it when the run is stopped before the next scan is tried", async () => {
    const f = fake({ a: bad() });
    f.ports.shouldStop = () => f.asked.length > 0;
    const { failed, failedRuns, waiting } = await run("ab", f.ports, new Map([["a", 2]]));
    expect(f.asked).toEqual(["a"]);
    expect(failed).toEqual([]);
    expect(failedRuns).toEqual(new Map([["a", 2]]));
    expect(waiting).toEqual([{ fileId: "a", why: "claude-failed" }]);
    expect(f.saved).toEqual([]);
  });

  it("logs the scan by name, with bank identifiers scrubbed from the error", async () => {
    const { ports, logged } = fake({ a: new ScanFailedError("Bad answer for DE00123456780000009876") });
    await run("ab", ports);
    expect(logged).toEqual(["Scan a.pdf: Claude couldn't read it (Bad answer for …). The next run tries again."]);
  });
});

describe("readScans: several scans fail in a row", () => {
  it.each(["ab", "abc", "abcd"])(
    "counts all of %s when the scan after them is answered, and reads the rest",
    async (failing) => {
      const { ports, asked, saved } = fake(Object.fromEntries([...failing].map((id) => [id, bad()])));
      const result = await run(`${failing}yz`, ports);
      expect(asked).toEqual([...failing, "y", "z"]);
      expect(result.failed).toEqual([...failing]);
      expect(result.failedRuns).toEqual(new Map([...failing].map((id) => [id, 1])));
      expect(result.waiting.map((w) => w.fileId)).toEqual([...failing]);
      expect(readsOf(saved)).toMatchObject({ y: stored, z: stored });
    },
  );

  it("starts the row again after each answer, so no number of bad scans four at a time stops Claude", async () => {
    const answers = Object.fromEntries([..."abcdfghi"].map((id) => [id, bad()]));
    const { ports, asked } = fake(answers);
    const { failed } = await run("abcdefghij", ports);
    expect(asked).toEqual([..."abcdefghij"]);
    expect(failed).toEqual([..."abcdfghi"]);
  });

  it.each(["ab", "abc", "abcd"])(
    "counts none of %s when the run ends on them, and all of them wait",
    async (failing) => {
      const { ports, saved } = fake(Object.fromEntries([...failing].map((id) => [id, bad()])));
      const result = await run(`y${failing}`, ports, new Map([["a", 2]]));
      expect(result.failed).toEqual([]);
      expect(result.failedRuns).toEqual(new Map([["a", 2]]));
      expect(result.waiting.map((w) => w.fileId)).toEqual([...failing]);
      expect(saved).toHaveLength(1);
    },
  );

  it("doesn't let two scans that always fail block a scan that arrives later", async () => {
    // a and c start apart. Once b and d are read, they're side by side in every later run.
    const answers = { a: bad(), c: bad() };
    let manifest = manifestOf("abcd");
    let failedRuns: ReadonlyMap<string, number> = new Map();
    for (const arriving of ["", "e", "f"]) {
      manifest = validateManifest({ entries: [...manifest.entries, ...[...arriving].map(entry)] });
      const f = fake(answers);
      failedRuns = (await readScans(manifest, manifest.entries, f.ports, failedRuns)).failedRuns;
      manifest = f.saved.at(-1)!;
    }
    expect(readsOf([manifest])).toEqual({
      a: COULDNT_READ,
      b: stored,
      c: COULDNT_READ,
      d: stored,
      e: stored,
      f: stored,
    });
  });
});

describe("readScans: every ask Claude didn't answer is counted, by the way the scan went", () => {
  it("counts a failed scan in its third failed run too, beside the scans Claude answered", async () => {
    const { ports } = fake({ a: bad(), b: bad(), c: bad() }, {}, "ce");
    const { counts, unanswered } = await run("abcde", ports, new Map([["b", 2]]));
    expect(unanswered).toEqual({ scanRoute: 2, textRoute: 1 });
    expect(counts).toMatchObject({ scanRoute: 1, textRoute: 1 });
  });

  it("counts the ask that found Claude unavailable, which may have been sent, and not the scans never asked about", async () => {
    const { ports } = fake({ b: unavailable() }, {}, "b");
    expect((await run("abcd", ports)).unanswered).toEqual({ scanRoute: 0, textRoute: 1 });
  });

  it("counts none when every scan is answered, or Claude is off", async () => {
    expect((await run("ab", fake().ports)).unanswered).toEqual({ scanRoute: 0, textRoute: 0 });
    expect((await run("ab", fake({}, { claude: null }).ports)).unanswered).toEqual({ scanRoute: 0, textRoute: 0 });
  });
});

describe("readScans: Claude is unavailable", () => {
  it("stops asking at once, and counts no scan as failed", async () => {
    const { ports, asked } = fake({ b: unavailable() });
    const { failed, waiting, counts } = await run("abc", ports);
    expect(asked).toEqual(["a", "b"]);
    expect(failed).toEqual([]);
    expect(waiting.map((w) => w.fileId)).toEqual(["b", "c"]);
    expect(counts).toMatchObject({ scanRoute: 1, waitingClaude: 2 });
  });

  it("takes five failures in a row as unavailable: none counts, all wait, and Claude isn't asked again", async () => {
    const { ports, asked, saved, logged } = fake({ a: bad(), b: bad(), c: bad(), d: bad(), e: bad() });
    const result = await run("abcdefg", ports, new Map([["a", 2]]));
    expect(asked).toEqual([..."abcde"]);
    expect(result.failed).toEqual([]);
    expect(result.failedRuns).toEqual(new Map([["a", 2]]));
    expect(result.waiting.map((w) => w.fileId)).toEqual([..."abcdefg"]);
    expect(result.counts).toMatchObject({ scanRoute: 0, waitingClaude: 7, unreadable: 0 });
    expect(result.unanswered).toEqual({ scanRoute: 5, textRoute: 0 });
    expect(saved).toEqual([]);
    expect(logged).toEqual([
      ...[..."abcd"].map(
        (id) => `Scan ${id}.pdf: Claude didn't answer (The answer wasn't JSON). It waits for the next run.`,
      ),
      "Scan e.pdf: Claude didn't answer (The answer wasn't JSON). It and the rest that need Claude wait for the next run.",
    ]);
  });

  it("doesn't count the failed scans just before the one that finds Claude unavailable", async () => {
    const { ports, asked } = fake({ a: bad(), c: bad(), d: bad(), e: unavailable() });
    const { failed, waiting } = await run("abcdef", ports, new Map([["c", 2]]));
    expect(asked).toEqual([..."abcde"]);
    expect(failed).toEqual(["a"]);
    expect(waiting.map((w) => w.fileId)).toEqual([..."acdef"]);
  });

  it("takes an error of neither class as unavailable, so a scan is never blamed for it", async () => {
    const { ports, asked } = fake({ a: new Error("spawn failed") });
    const { failed, waiting } = await run("ab", ports);
    expect(asked).toEqual(["a"]);
    expect(failed).toEqual([]);
    expect(waiting.map((w) => w.fileId)).toEqual(["a", "b"]);
  });
});

describe("readScans: the third failed run", () => {
  it("stores the scan as unreadable with what to do, and doesn't list it as waiting", async () => {
    const { ports, saved, logged } = fake({ a: bad() });
    const result = await run("ab", ports, new Map([["a", 2]]));
    expect(result.failed).toEqual(["a"]);
    expect(result.failedRuns).toEqual(new Map([["a", 3]]));
    expect(result.waiting).toEqual([]);
    expect(result.counts).toMatchObject({ scanRoute: 1, waitingClaude: 0, unreadable: 1 });
    expect(saved).toHaveLength(1);
    expect(readsOf(saved)).toEqual({ a: COULDNT_READ, b: stored });
    expect(CLAUDE_TEXT.couldntRead).toBe(COULDNT_READ.unreadable);
    expect(logged).toEqual([
      "Scan a.pdf: Claude couldn't read it in 3 runs (The answer wasn't JSON). It's stored as unreadable.",
    ]);
  });

  it("stores each of two in a row that an answer follows", async () => {
    const { ports, saved } = fake({ a: bad(), b: bad() });
    const given = new Map([
      ["a", 2],
      ["b", 2],
    ]);
    expect((await run("abc", ports, given)).waiting).toEqual([]);
    expect(readsOf(saved)).toEqual({ a: COULDNT_READ, b: COULDNT_READ, c: stored });
  });

  it("stores and saves it when it's the last scan", async () => {
    const { ports, saved } = fake({ a: bad() });
    const { waiting } = await run("a", ports, new Map([["a", 2]]));
    expect(waiting).toEqual([]);
    expect(readsOf(saved)).toEqual({ a: COULDNT_READ });
  });

  it("keeps it waiting after the second", async () => {
    const { ports, saved } = fake({ a: bad() });
    const { failedRuns, waiting } = await run("a", ports, new Map([["a", 1]]));
    expect(failedRuns).toEqual(new Map([["a", 2]]));
    expect(waiting.map((w) => w.fileId)).toEqual(["a"]);
    expect(saved).toEqual([]);
  });
});

describe("readScans: the failures it was given", () => {
  it("leaves a scan that reads well with none, keeps every other scan's, and doesn't change the map given", async () => {
    const { ports } = fake({ b: "held" });
    const given = new Map([
      ["a", 2],
      ["b", 1],
      ["z", 1],
    ]);
    const { failed, failedRuns } = await run("ab", ports, given);
    expect(failed).toEqual([]);
    expect(failedRuns).toEqual(
      new Map([
        ["b", 1],
        ["z", 1],
      ]),
    );
    expect(given.get("a")).toBe(2);
  });

  it("leaves a scan that free reading reads with none", async () => {
    const { ports, asked } = fake(
      {},
      {
        freeRead: () => ({
          sure: true,
          reading: {
            vendor: "Kaufmuster",
            amountCents: 2645,
            date: { day: 18, month: 3, year: 2026 },
            kind: "receipt",
            paidBy: "card",
            card: "0007",
          },
          row: {
            tab: "(3) March 2026",
            rowIndex: 4,
            date: { day: 18, month: 3, year: 2026 },
            amountCents: 2645,
            vendor: "Kaufmuster",
            category: "Supplies",
          },
        }),
      },
    );
    const { failedRuns } = await run("a", ports, new Map([["a", 2]]));
    expect(asked).toEqual([]);
    expect(failedRuns).toEqual(new Map());
  });

  it("keeps them all while Claude is off", async () => {
    const { ports } = fake({}, { claude: null });
    const { failed, failedRuns, waiting } = await run("a", ports, new Map([["a", 2]]));
    expect(failed).toEqual([]);
    expect(failedRuns).toEqual(new Map([["a", 2]]));
    expect(waiting).toEqual([{ fileId: "a", why: "claude-off" }]);
  });
});
