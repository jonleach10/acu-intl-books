// The app on the admin's two Macs, over one set of fakes: one Drive, one finance sheet and one run lock. Both Macs have
// the same computer name and the same person signed in, and only the letters after the name tell them apart. Synthetic
// data only.

import { describe, expect, it } from "vitest";
import type { LockView, MonthsView } from "../src/app/api";
import { STALE_MS } from "../src/shared/run-lock/record";
import {
  type Built,
  buildApp,
  demoFakes,
  events,
  FINANCE,
  gate,
  get,
  JANUARY,
  line,
  lockRecord,
  post,
} from "./helpers/app-context";

const KIND = { kind: "mark-no-receipt" };
const DESKTOP = "Admins-Mac.local#aaaabbbb";
const LAPTOP = "Admins-Mac.local#ccccdddd";

/** The app on one Mac: only its own process runs there. */
const appOn = (on: ReturnType<typeof demoFakes>, host: string, pid: number): Built =>
  buildApp({ on, thisMac: { host, pid, processAlive: (p) => p === pid } });

/** The desktop's app and the laptop's, on one January with a bank fee to mark and a row that needs a receipt. */
async function twoMacs(laptop = LAPTOP) {
  const on = demoFakes();
  const finance = on.fakes.sheet(FINANCE);
  await finance.addMonth(JANUARY, [
    line("05.01.2026", "Demo Bank", "€4.40", "Bank Fees"),
    line("06.01.2026", "Fiktiv Books", "€13.00", "Books"),
  ]);
  return { on, finance, desktop: appOn(on, DESKTOP, 4242), laptop: appOn(on, laptop, 5151) };
}

/** Holds the finance sheet's first write until `open`, so the run that makes it is going meanwhile. */
function holdFirstWrite(finance: Awaited<ReturnType<typeof twoMacs>>["finance"]) {
  const [reached, released] = [gate(), gate()];
  const write = finance.writeCells.bind(finance);
  finance.writeCells = async (sheetId, writes) => {
    if (finance.writes.length === 0) {
      reached.open();
      await released.opened;
    }
    return write(sheetId, writes);
  };
  return { reached: reached.opened, release: released.open };
}

/** Every run from here on refreshes no record, as when its Mac sleeps or its process has died. */
const noTimers = (fakes: Built["fakes"]): void => void (fakes.clock.every = () => () => {});

const start = async ({ app }: Built) => {
  const res = await post(app, "/api/runs", KIND);
  return { status: res.status, body: (await res.json()) as { runId?: string; error?: string } };
};
const january = async ({ app }: Built) =>
  ((await (await get(app, "/api/months")).json()) as MonthsView).months.find((m) => m.tab === JANUARY)!;
const lock = async ({ app }: Built) => (await (await get(app, "/api/lock")).json()) as LockView;

describe("two Macs with one computer name", () => {
  it("refuse the second a run while the first one's goes, writing nothing, then show its changes and let it start", async () => {
    const { on, finance, desktop, laptop } = await twoMacs();
    const { reached, release } = holdFirstWrite(finance);
    const first = await start(desktop);
    expect(first.status).toBe(202);
    await reached;
    expect(await january(laptop)).toMatchObject({ done: 0 });
    const before = [on.fakes.spreadsheets.journal.length, on.fakes.drive.files.length];

    const refused = await start(laptop);

    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(
      /^A run is going on another Mac: Mark rows that need no receipt, started by Demo admin \(admin@example\.org\) \(app\) at .* Try again when it finishes\.$/,
    );
    expect([on.fakes.spreadsheets.journal.length, on.fakes.drive.files.length]).toEqual(before);
    expect(lockRecord(on.fakes)).toMatchObject({ run: first.body.runId, process: `${DESKTOP}:4242` });

    release();
    expect((await events(desktop.app, first.body.runId!)).at(-1)).toMatchObject({ outcome: "finished" });

    expect(await lock(laptop)).toEqual({ state: "free" });
    expect(await january(laptop)).toMatchObject({ done: 1 });
    const second = await start(laptop);
    expect(second.status).toBe(202);
    expect((await events(laptop.app, second.body.runId!)).at(-1)).toMatchObject({
      outcome: "finished",
      counts: { marked: 0 },
    });
    expect(lockRecord(on.fakes)).toMatchObject({ run: "", process: "" });
  });

  it("say on each screen whose run it is: another Mac's on the laptop, today's words on the desktop", async () => {
    const { finance, desktop, laptop } = await twoMacs();
    const { reached, release } = holdFirstWrite(finance);
    const { body } = await start(desktop);
    await reached;

    expect(await lock(laptop)).toMatchObject({
      ours: false,
      banner: expect.stringMatching(/^A run is going on another Mac: Mark rows .* changes wait until it finishes\.$/),
    });
    expect(await lock(desktop)).toMatchObject({ ours: true, banner: expect.stringMatching(/^A run is going: Mark/) });
    const again = await start(desktop);
    expect([again.status, again.body.error]).toEqual([409, expect.stringMatching(/^A run is going: Mark/)]);

    release();
    await events(desktop.app, body.runId!);
  });

  it.each([
    ["the desktop asks first", (d: Built, l: Built) => [d, l]],
    ["the laptop asks first", (d: Built, l: Built) => [l, d]],
  ])("that start at the same moment: one holds the lock and the other is refused, when %s", async (_who, order) => {
    const { on, finance, desktop, laptop } = await twoMacs();
    const { reached, release } = holdFirstWrite(finance);

    const results = await Promise.all(order(desktop, laptop).map(start));

    expect(results.map((r) => r.status).sort()).toEqual([202, 409]);
    const winner = results.find((r) => r.status === 202)!;
    expect(results.find((r) => r.status === 409)!.body.error).toMatch(/^A run is going on another Mac: /);
    await reached;
    expect(lockRecord(on.fakes).run).toBe(winner.body.runId);
    release();
    const by = results.indexOf(winner) === 0 ? order(desktop, laptop)[0]! : order(desktop, laptop)[1]!;
    expect((await events(by.app, winner.body.runId!)).at(-1)).toMatchObject({ outcome: "finished" });
    expect(finance.writes).toHaveLength(1);
  });

  it("keep a sleeping Mac's run its own for 10 minutes; then the other takes over, and the sleeper stops writing", async () => {
    const { on, finance, desktop, laptop } = await twoMacs();
    await finance.addMonth("(2) February 2026", [line("05.02.2026", "Demo Bank", "€4.40", "Bank Fees")]);
    noTimers(on.fakes);
    const { reached, release } = holdFirstWrite(finance);
    const slept = await start(desktop);
    await reached;
    const refreshed = Date.parse(lockRecord(on.fakes).refreshed);

    await on.fakes.clock.advance(refreshed + STALE_MS - on.fakes.now().getTime());
    expect((await start(laptop)).status).toBe(409);
    await on.fakes.clock.advance(1_000);
    const taken = await start(laptop);
    expect(taken.status).toBe(202);
    // The desktop wakes in its first step: it ends that one, looks at the lock and stops.
    release();

    expect((await events(laptop.app, taken.body.runId!)).at(-1)).toMatchObject({ outcome: "finished" });
    expect((await events(desktop.app, slept.body.runId!)).at(-1)).toMatchObject({ outcome: "lost-lock" });
  });
});

describe("one Mac whose app crashed in a run", () => {
  /** A January with a bank fee, and the record a run left when its process died a moment ago. */
  async function crashed(host: string, relaunched: string) {
    const { on, finance } = await twoMacs();
    noTimers(on.fakes);
    const { reached } = holdFirstWrite(finance);
    await start(appOn(on, host, 4242));
    await reached;
    return { on, app: appOn(on, relaunched, 6161) };
  }

  it.each([
    ["with the same name", DESKTOP],
    ["with a new name from another network", "Admins-Mac-2.router.example#aaaabbbb"],
  ])("starts the next run at once, %s", async (_what, relaunched) => {
    const { app } = await crashed(DESKTOP, relaunched);
    expect(await lock(app)).toEqual({ state: "free" });
    expect((await start(app)).status).toBe(202);
  });

  it("waits until the record is 10 minutes old when the letters differ, as when the hardware ID can't be read", async () => {
    const { on, app } = await crashed(DESKTOP, "Admins-Mac.local#eeeeffff");
    expect((await start(app)).status).toBe(409);
    await on.fakes.clock.advance(STALE_MS + 1_000);
    expect((await start(app)).status).toBe(202);
  });
});

it("a run leaves no Mac's name or letters in any sheet or server log once it has ended", async () => {
  const { on, desktop } = await twoMacs();
  const { body } = await start(desktop);
  await events(desktop.app, body.runId!);
  const everywhere = JSON.stringify(
    on.fakes.spreadsheets.ids().map((id) => on.fakes.sheet(id).tabs.map((t) => [t.title, t.grid])),
  );
  expect(everywhere).toContain(body.runId!);
  expect(everywhere).not.toMatch(/Admins-Mac|aaaabbbb/);
  expect(desktop.served.join("\n")).not.toMatch(/Admins-Mac|aaaabbbb/);
});
