// The line of the admin's clicks (click-line.ts) by itself: what is sent next, what may be taken back, what comes back.

import { describe, expect, it } from "vitest";
import {
  type ClickLine,
  EMPTY_LINE,
  inLine,
  joined,
  lineAnswered,
  pauseOver,
  runOver,
  setLeaving,
  takenBack,
} from "../src/app/web/click-line";

type Click = { n: number };
type Line = ClickLine<Click>;

const line = (...ns: number[]): Line => ns.reduce<Line>((to, n) => joined(to, { n }, false), EMPTY_LINE);
/** The one on its way, and those that wait. */
const shows = ({ going, waiting }: Line) => [going?.n ?? null, waiting.map((c) => c.n)];
const backOf = ({ back }: { back: Click[] }) => back.map((c) => c.n);

describe("the line", () => {
  it("sends the first at once, and each next one when the last is done, in order", () => {
    let now = line(1, 2, 3);
    expect(shows(now)).toEqual([1, [2, 3]]);
    for (const then of [
      [2, [3]],
      [3, []],
      [null, []],
    ]) {
      const done = lineAnswered(now, "done");
      expect([shows(done.line), done.back]).toEqual([then, []]);
      now = done.line;
    }
    expect(now).toEqual(EMPTY_LINE);
  });

  it("goes on after a refusal, which alone comes back", () => {
    const refused = lineAnswered(lineAnswered(line(1, 2, 3), "done").line, "refused");
    expect([shows(refused.line), backOf(refused)]).toEqual([[3, []], [2]]);
  });

  it("stops when Google or the app didn't do it, and gives all of them back in order", () => {
    const stopped = lineAnswered(line(1, 2, 3), "stop");
    expect([stopped.line, backOf(stopped)]).toEqual([EMPTY_LINE, [1, 2, 3]]);
  });

  it("takes no answer when nothing is on its way", () => {
    const held = joined(EMPTY_LINE as Line, { n: 1 }, true);
    expect(lineAnswered(held, "stop")).toEqual({ line: held, back: [] });
  });
});

describe("Take Back", () => {
  it.each([
    [2, [3, 4]],
    [3, [2, 4]],
    [4, [2, 3]],
  ])("takes out %i of those that wait, and leaves the others in their order", (n, rest) => {
    const taken = takenBack(line(1, 2, 3, 4), n);
    expect([taken.click, shows(taken.line)]).toEqual([{ n }, [1, rest]]);
  });

  it("gets nothing for one that has been sent, is done or isn't there", () => {
    const sent = line(1, 2);
    for (const n of [1, 9]) expect(takenBack(sent, n)).toEqual({ line: sent, click: null });
  });

  it("in the moment its turn comes gets one or the other, whichever is first", () => {
    const before = line(1, 2, 3);
    // The answer first: the second is sent, and can't be taken back.
    const { line: turned } = lineAnswered(before, "done");
    expect(turned.going).toEqual({ n: 2 });
    expect(takenBack(turned, 2)).toEqual({ line: turned, click: null });
    // The click first: the second is never sent.
    const { line: taken } = takenBack(before, 2);
    expect(shows(lineAnswered(taken, "done").line)).toEqual([3, []]);
  });
});

describe("a run", () => {
  it("that was in the way makes all of them wait, the one that was sent first, and gives nothing back", () => {
    const held = lineAnswered(line(1, 2), "run");
    expect([shows(held.line), held.back, held.line.runGoing]).toEqual([[null, [1, 2]], [], true]);
    // One more waits too, and any of them can be taken back.
    const more = joined(held.line, { n: 3 }, false);
    expect(shows(more)).toEqual([null, [1, 2, 3]]);
    expect(shows(takenBack(more, 1).line)).toEqual([null, [2, 3]]);
    expect(shows(runOver(more))).toEqual([1, [2, 3]]);
  });

  it("over, sends the same click as another object, so that it is sent a second time", () => {
    const first = line(1);
    const again = runOver(lineAnswered(first, "run").line);
    expect(again.going).toEqual(first.going);
    expect(again.going).not.toBe(first.going);
  });

  it("that is known to be going sends nothing, and is forgotten once the line is empty", () => {
    const held = joined(EMPTY_LINE as Line, { n: 1 }, true);
    expect(shows(held)).toEqual([null, [1]]);
    expect(takenBack(held, 1).line).toEqual(EMPTY_LINE);
  });
});

describe("one whose turn it isn't yet", () => {
  const notYet = (notYetMs: number, of = line(1, 2, 3)) => lineAnswered(of, { notYetMs });

  it("is the first of those that wait again, nothing is sent until the pause is over, and it is sent then", () => {
    const { line: paused, back } = notYet(20_000);
    expect([shows(paused), back, paused.pause]).toEqual([[null, [1, 2, 3]], [], { ms: 20_000 }]);
    expect(shows(joined(paused, { n: 4 }, false))).toEqual([null, [1, 2, 3, 4]]);
    expect(shows(pauseOver(paused))).toEqual([1, [2, 3]]);
  });

  it("can be taken back meanwhile, and the next one keeps the pause", () => {
    const taken = takenBack(notYet(20_000).line, 1);
    expect([taken.click, shows(taken.line)]).toEqual([{ n: 1 }, [null, [2, 3]]]);
    expect(takenBack(notYet(20_000, line(1)).line, 1).line).toEqual(EMPTY_LINE);
  });

  it("is never sent again within a second", () => {
    for (const ms of [0, -5, 999]) expect(notYet(ms).line.pause).toEqual({ ms: 1000 });
  });

  it("waits for a run as well as for the pause", () => {
    const both = joined(notYet(1000).line, { n: 4 }, true);
    expect(shows(pauseOver(both))).toEqual([null, [1, 2, 3, 4]]);
    expect(shows(runOver(pauseOver(both)))).toEqual([1, [2, 3, 4]]);
  });
});

describe("leaving", () => {
  it("sends nothing more after the one on its way, and goes on when the admin stays", () => {
    const { line: left } = lineAnswered(setLeaving(line(1, 2, 3), true), "done");
    expect(shows(left)).toEqual([null, [2, 3]]);
    expect(shows(setLeaving(left, false))).toEqual([2, [3]]);
  });

  it("ends when the one on its way stops the line", () => {
    const { line: stopped, back } = lineAnswered(setLeaving(line(1, 2), true), "stop");
    expect([stopped.leaving, inLine(stopped), back.length]).toEqual([null, [], 2]);
  });
});
