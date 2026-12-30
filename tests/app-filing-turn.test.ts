// A filing from the receipts' line gives way on the server: it starts only when Google's 60 reads a minute leave room for what
// the admin clicks next, and any other click goes ahead of one that waits. On the fakes, synthetic data only.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { describe, expect, it, vi } from "vitest";
import type {
  LineOffer,
  LockView,
  ReceiptFiled,
  ReceiptNotFiled,
  ScanDetail,
  UndoPreview,
  WaitingReceipts,
} from "../src/app/api";
import { RUN_KINDS, type RunKindDef, type RunKinds } from "../src/app/server/runs";
import { singleAction } from "../src/app/server/single-action";
import { FakeClock } from "../src/sandbox/fakes/clock";
import { cell } from "../src/sandbox/fakes/sheets";
import { Sheets } from "../src/shared/google/sheets";
import { STALE_MS } from "../src/shared/run-lock/record";
import { READS_A_MINUTE, SheetsReads, sheetsReads } from "../src/shared/sheets-reads";
import { BY_HAND_SAYS } from "../src/tools/receipts-inbox/by-hand";
import { readStored } from "../src/tools/receipts-inbox/stored-scan";
import { events, FINANCE, gate, get, plantSupportRun, post, TOOL } from "./helpers/app-context";
import { BAKERY, BOOKS, FOLDERS, GARAGE, itemOn, OCTOBER, type ReceiptsApp, receiptsApp } from "./helpers/receipts-app";

const TRAMS = "Example Trams\n08.10.2026\nSumme 3,00 EUR\nKartenzahlung";
const LINES = [
  ["05.10.2026", 1400, BAKERY],
  ["06.10.2026", 2000, BOOKS],
  ["07.10.2026", 3000, GARAGE],
  ["08.10.2026", 300, TRAMS],
] as const;

/** Four receipts that wait, each with the click that files it. */
async function fourToFile(runKinds?: RunKinds) {
  const w = await receiptsApp({}, { runKinds });
  const ids = LINES.map(([, , says], i) => w.put(FOLDERS.inbox, `${i}.pdf`, says));
  await w.items(ids.map((id) => itemOn(3, id)));
  const clicks: { path: string; body: object }[] = [];
  for (const [i, id] of ids.entries()) {
    const line = { year: 2026, key: `row:${OCTOBER}|${LINES[i]![0]}|${LINES[i]![1]}|1` };
    const at = `/api/scans/${id}/offer?year=2026&key=${encodeURIComponent(line.key)}`;
    const { offer } = await w.ok<LineOffer>(at);
    clicks.push({ path: `/api/scans/${id}/file`, body: { line, mark: offer!.mark } });
  }
  return { w, clicks };
}

/** Counts each read of any spreadsheet as Sheets does, and keeps the most there were in any minute. */
function counting({ fakes }: ReceiptsApp) {
  const reads = new SheetsReads(fakes.clock);
  const sent: number[] = [];
  let most = 0;
  const open = fakes.openSheets;
  fakes.openSheets = async (target) =>
    new Proxy(await open(target), {
      get(sheet, key) {
        const value = Reflect.get(sheet, key) as unknown;
        if (typeof value !== "function" || !/^(list|read|contents|overview)/.test(String(key))) return value;
        return (...args: unknown[]) => {
          const now = fakes.clock.now().getTime();
          sent.push(now);
          reads.count();
          most = Math.max(most, sent.filter((at) => at > now - 60_000).length);
          return (value as (...a: unknown[]) => unknown).apply(sheet, args);
        };
      },
    });
  return { reads, most: () => most };
}

type Answer = ReceiptFiled & ReceiptNotFiled;
async function send({ app }: ReceiptsApp, { path, body }: { path: string; body: object }, behind = false) {
  const res = await post(app, path, behind ? { ...body, behind } : body);
  return { status: res.status, body: (await res.json()) as Answer };
}

describe("a line of filings", () => {
  it("leaves room for a month that is opened after any of them", async () => {
    const { w, clicks } = await fourToFile();
    const { reads, most } = counting(w);
    w.ctx.opts.sheetsReads = reads;
    let tries = 0;
    for (const [i, click] of clicks.entries()) {
      let answer = await send(w, click, i > 0);
      // As the page does.
      for (; answer.body.notYetMs !== undefined; answer = await send(w, click, true)) {
        tries++;
        await w.fakes.clock.advance(answer.body.notYetMs);
      }
      expect(answer.status).toBe(200);
      // The page's new look after the filing, and the months.
      await w.ok<WaitingReceipts>("/api/scans");
      expect((await get(w.app, "/api/months")).status).toBe(200);
    }
    expect(most()).toBeLessThanOrEqual(READS_A_MINUTE);
    // It waits as long as it's told, and not a second at a time.
    expect(tries).toBeGreaterThan(0);
    expect(tries).toBeLessThanOrEqual(6);
  });

  it("would use up the minute without that", async () => {
    const { w, clicks } = await fourToFile();
    const { most } = counting(w);
    for (const click of clicks) {
      expect((await send(w, click)).status).toBe(200);
      await w.ok<WaitingReceipts>("/api/scans");
    }
    expect(most()).toBeGreaterThan(READS_A_MINUTE);
  });

  it("lets the first click, with none before it, start at once however full the minute is", async () => {
    const { w, clicks } = await fourToFile();
    w.ctx.opts.sheetsReads = { msUntil: () => 60_000 };
    expect((await send(w, clicks[0]!)).status).toBe(200);
  });

  it("is answered at once when there is no room, with nothing begun or read, and Quit doesn't wait", async () => {
    const { w, clicks } = await fourToFile();
    w.ctx.opts.sheetsReads = { msUntil: () => 23_000 };
    w.calls();
    expect(await send(w, clicks[0]!, true)).toMatchObject({ status: 409, body: { notYetMs: 23_000 } });
    expect([w.calls(), w.fakes.sheet(FINANCE).writes]).toEqual([{}, []]);
    // Any other click goes meanwhile.
    expect((await send(w, clicks[1]!)).status).toBe(200);
    expect(w.ctx.lifetime.quit()).toEqual({ status: 202 });
  });

  it.each(["file", "set-aside"])(
    "told to come again isn't a change for the kept reads, and one that starts is: %s",
    async (to) => {
      const { w, clicks } = await fourToFile();
      const change = vi.spyOn(w.ctx.lineReads, "whileChanging");
      const click = { ...clicks[0]!, path: clicks[0]!.path.replace(/file$/, to) };
      if (to === "set-aside") {
        const { aside } = await w.ok<ScanDetail>(click.path.replace(/\/set-aside$/, ""));
        click.body = { reason: "not-ours", mark: aside!.mark };
      }
      const isNone = () => change.mock.lastCall![1]!();
      w.ctx.opts.sheetsReads = { msUntil: () => 23_000 };
      expect([(await send(w, click, true)).body.notYetMs, isNone()]).toEqual([23_000, true]);
      w.ctx.opts.sheetsReads = { msUntil: () => 0 };
      expect([(await send(w, click, true)).status, isNone()]).toEqual([200, false]);
    },
  );

  it("isn't told to come back within a second", async () => {
    const { w, clicks } = await fourToFile();
    w.ctx.opts.sheetsReads = { msUntil: () => 3 };
    expect((await send(w, clicks[0]!, true)).body.notYetMs).toBe(1000);
  });

  it("waits for a click that is on its way, and starts once that is over", async () => {
    const { w, clicks } = await fourToFile();
    const { open, opened } = gate();
    const click = singleAction(w.ctx, {
      why: "Demo",
      click: "Changing a rule",
      check: async () => {
        await opened;
        return { refuse: { status: 422, body: { error: "No." } } };
      },
      write: async () => null,
    });
    expect((await send(w, clicks[0]!, true)).body.notYetMs).toBe(1000);
    open();
    await click;
    expect((await send(w, clicks[0]!, true)).status).toBe(200);
  });

  it("waits for the second of two clicks too, once the first is over", async () => {
    const { w, clicks } = await fourToFile();
    const gated = () => {
      const { open, opened } = gate();
      const click = singleAction(w.ctx, {
        why: "Demo",
        click: "Changing a rule",
        check: async () => {
          await opened;
          return { refuse: { status: 422, body: { error: "No." } } };
        },
        write: async () => null,
      });
      return { open, click };
    };
    const [first, second] = [gated(), gated()];
    first.open();
    await first.click;
    expect((await send(w, clicks[0]!, true)).body.notYetMs).toBe(1000);
    second.open();
    await second.click;
    expect((await send(w, clicks[0]!, true)).status).toBe(200);
  });

  it("gives the last room to one of two that ask at once", async () => {
    const { w, clicks } = await fourToFile();
    w.ctx.opts.sheetsReads = { msUntil: () => 0 };
    const both = await Promise.all([send(w, clicks[0]!, true), send(w, clicks[1]!, true)]);
    expect(both.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(both.filter((a) => a.body.notYetMs === 1000)).toHaveLength(1);
  });

  it("says what is wrong with Settings and not that it should come again, since each request reads them then", async () => {
    const { w, clicks } = await fourToFile();
    w.ctx.opts.sheetsReads = { msUntil: () => 60_000 };
    const settings = w.fakes.sheet(TOOL).tab("Settings").grid;
    settings.find((r) => r[0]!.text === "Signer")![1] = cell("");
    await w.ctx.settings.read({ fresh: true });
    const { status, body } = await send(w, clicks[0]!, true);
    expect([status, body.notYetMs]).toEqual([422, undefined]);
  });

  it("refuses a body that says it another way", async () => {
    const { w, clicks } = await fourToFile();
    expect((await post(w.app, clicks[0]!.path, { ...clicks[0]!.body, behind: "yes" })).status).toBe(400);
    expect(w.fakes.sheet(FINANCE).writes).toEqual([]);
  });
});

describe("a receipt to set aside in the line", () => {
  /** The second receipt as a copy of the first, by the bank line that one goes on. */
  async function copyOfFirst() {
    const { w, clicks } = await fourToFile();
    const [original, other] = [clicks[0]!, clicks[1]!];
    const id = other.path.split("/")[3]!;
    const aside = async () => {
      const { mark } = (await w.ok<ScanDetail>(`/api/scans/${id}`)).aside!;
      const { line } = original.body as { line: object };
      return { path: `/api/scans/${id}/set-aside`, body: { reason: "copy", mark, copyOf: line } };
    };
    const originalId = original.path.split("/")[3]!;
    return { w, original, originalId, id, aside };
  }

  it("gives way as a filing does, with nothing begun", async () => {
    const { w, aside } = await copyOfFirst();
    const click = await aside();
    w.ctx.opts.sheetsReads = { msUntil: () => 23_000 };
    w.calls();
    expect(await send(w, click, true)).toMatchObject({ status: 409, body: { notYetMs: 23_000 } });
    expect(w.calls()).toEqual({});
    expect((await post(w.app, click.path, { ...click.body, behind: "yes" })).status).toBe(400);
  });

  it("goes aside as a copy once its original is on that line, and is refused with why while it isn't", async () => {
    const { w, original, originalId, id, aside } = await copyOfFirst();
    // The original was taken back, or refused.
    const refused = await send(w, await aside(), true);
    expect(refused).toEqual({ status: 409, body: { error: BY_HAND_SAYS.keptGone } });
    const copy = await aside();
    expect((await send(w, original)).status).toBe(200);
    // The very click that stood behind it.
    expect((await send(w, copy, true)).status).toBe(200);
    const { properties } = w.fakes.drive.files.find((f) => f.id === id)!;
    expect(readStored(properties ?? {}).stored.decisions).toEqual({ duplicateOf: originalId });
  });

  it("says apart what stops any receipt and what is about this one", async () => {
    const { w, original, aside } = await copyOfFirst();
    const { path, body } = await aside();
    const ofNothing = { reason: body.reason, mark: body.mark };
    expect((await send(w, { path, body: ofNothing })).body).toEqual({ error: BY_HAND_SAYS.copyOfWhat });
    const settings = w.fakes.sheet(TOOL).tab("Settings").grid;
    settings.find((r) => r[0]!.text === "Signer")![1] = cell("");
    for (const click of [original, { path, body }])
      expect(await send(w, click)).toMatchObject({ status: 422, body: { refusesAll: true } });
  });
});

describe("an undo on its way", () => {
  it("is waited for by a filing, which then goes in, and the undone one's line is offered only once it's free", async () => {
    const { w, clicks } = await fourToFile();
    const [first, second] = [clicks[0]!, clicks[1]!];
    const idOf = ({ path }: { path: string }) => path.split("/")[3]!;
    const undo = `/api/undo/changes/${(await send(w, first)).body.change!}`;
    const { digest } = await w.ok<UndoPreview>(undo);
    const { open, opened } = gate();
    const reached = gate();
    const sheet = w.fakes.sheet(FINANCE);
    for (const name of ["writeCells", "batchUpdate"] as const) {
      const write = sheet[name].bind(sheet) as (...args: unknown[]) => Promise<void>;
      Object.assign(sheet, {
        [name]: async (...args: unknown[]) => {
          reached.open();
          await opened;
          return write(...args);
        },
      });
    }
    const undone = post(w.app, undo, { digest });
    await reached.opened;

    // The second receipt on the first one's bank line, and on its own.
    const onFirsts = () => {
      const { line } = first.body as { line: { key: string } };
      return w.ok<LineOffer>(`/api/scans/${idOf(second)}/offer?year=2026&key=${encodeURIComponent(line.key)}`);
    };
    expect((await onFirsts()).offer).toBeNull();
    expect((await send(w, second, true)).body.notYetMs).toBe(1000);
    open();
    expect((await undone).status).toBe(200);
    const pile = await w.ok<WaitingReceipts>("/api/scans");
    expect(pile.receipts.map((r) => r.scan)).toContain(idOf(first));
    expect((await onFirsts()).offer).not.toBeNull();
    expect((await send(w, second, true)).status).toBe(200);
    const receipts = sheet.tab(OCTOBER).grid.slice(1, 3);
    expect(receipts.map((row) => row[5]!.chipUris.some((uri) => uri.includes(idOf(second))))).toEqual([false, true]);
    expect(receipts[0]![5]!.chipUris).toEqual([]);
  });
});

// The page sends the line's next one again once the lock reads free (web-receipts.test.tsx): it has to, and the filing to go in.
describe("a run that was in the way and ended badly", () => {
  const lock = async (w: ReceiptsApp) => (await w.ok<LockView>("/api/lock")).state;

  it.each(["failed", "stopped"] as const)("lets the filing in once it has %s", async (outcome) => {
    const { open, opened } = gate();
    const demo: RunKindDef = {
      what: "Try a demo run",
      usesAmazon: false,
      steps: async () => [
        {
          name: "Wait",
          run: async () => {
            await opened;
            if (outcome === "failed") throw new Error("It broke");
          },
        },
        { name: "Never", run: async () => {} },
      ],
      finished: () => "Done",
    };
    const { w, clicks } = await fourToFile({ ...RUN_KINDS, demo });
    const { program } = await w.ctx.settings.read({ fresh: true });
    const run = await w.ctx.runs.start("demo", w.ctx.runDeps(program));
    if (run.status !== 202) throw new Error("The run didn't start");
    expect(await send(w, clicks[0]!)).toMatchObject({ status: 409, body: { runGoing: true } });
    expect(await lock(w)).toBe("held");
    if (outcome === "stopped") expect((await post(w.app, `/api/runs/${run.runId}/stop`)).status).toBe(202);
    open();
    expect((await events(w.app, run.runId)).at(-1)).toMatchObject({ type: "done", outcome });
    expect(await lock(w)).toBe("free");
    expect((await send(w, clicks[0]!, true)).status).toBe(200);
  });

  it("lets the filing in once the record that a crashed one left counts as stale", async () => {
    const { w, clicks } = await fourToFile();
    plantSupportRun(w.fakes);
    expect(await send(w, clicks[0]!)).toMatchObject({ status: 409, body: { runGoing: true } });
    await w.fakes.clock.advance(STALE_MS);
    expect(await lock(w)).toBe("held");
    await w.fakes.clock.advance(1_000);
    expect(await lock(w)).toBe("free");
    expect((await send(w, clicks[0]!, true)).status).toBe(200);
  });
});

describe("the count of reads", () => {
  it("is of the last minute, and says how long until enough of them are older", async () => {
    const clock = new FakeClock(new Date("2026-11-14T14:20:00.000Z"));
    const reads = new SheetsReads(clock);
    reads.count();
    await clock.advance(10_000);
    reads.count();
    reads.count();
    expect([3, 2, 1, 0].map((most) => reads.msUntil(most))).toEqual([0, 50_000, 60_000, 60_000]);
    await clock.advance(50_000);
    expect([reads.msUntil(2), reads.msUntil(1)]).toEqual([0, 10_000]);
  });

  it("has every read that Sheets sends, one sent again too, and no write", async () => {
    const count = vi.spyOn(sheetsReads, "count");
    let refusals = 1;
    const get = async () => {
      if (refusals-- > 0) throw Object.assign(new Error("Quota exceeded"), { status: 429 });
      return { data: { sheets: [{ properties: { title: "One" } }] } };
    };
    const api = { spreadsheets: { get, batchUpdate: async () => ({ data: {} }) } } as unknown as sheets_v4.Sheets;
    const sheets = new Sheets(undefined as never, "id", api, async () => {});
    await sheets.listTabs();
    expect(count).toHaveBeenCalledTimes(2);
    await sheets.overview();
    await sheets.contents();
    await sheets.readValidation("One", 0);
    await sheets.readCells("One");
    await sheets.readTabs(["One"]);
    expect(count).toHaveBeenCalledTimes(7);
    await sheets.writeCells(1, [{ row: 0, col: 0, value: { kind: "text", text: "x" } }]);
    await sheets.batchUpdate([{}]);
    await sheets.addTab("Two");
    await sheets.deleteTab(1);
    expect(count).toHaveBeenCalledTimes(7);
    count.mockRestore();
  });
});
