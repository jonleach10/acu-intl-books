// The admin's clicks in a line: what is sent next, what may be taken back, and what comes back when one isn't done. Pure,
// and it knows nothing of what a click is, so any click that changes something can stand in one. The Receipts screen's
// filings do (receipts-view.ts).
//
// One is sent at a time, the next when the last is answered. A click leaves the waiting ones the moment it is sent, here and
// nowhere else, so at any moment it can be taken back or it is on its way, and never both.

export interface ClickLine<C extends { n: number }> {
  /** The one that is on its way. Each time one is sent, also a second time, it is another object. */
  going: C | null;
  /** The next one first. */
  waiting: readonly C[];
  /** A run is going: nothing is sent until it's over. */
  runGoing: boolean;
  /** The server said that it isn't their turn yet: nothing is sent for so long. */
  pause: { ms: number } | null;
  /** The admin is quitting: nothing more is sent but the one by this number, which the app promised to save first. */
  leaving: { after: number | null } | null;
}

export const EMPTY_LINE: ClickLine<never> = {
  going: null,
  waiting: [],
  runGoing: false,
  pause: null,
  leaving: null,
};

/** The shortest pause between two tries, whatever the server says. */
const PAUSE_MS = 1000;

/**
 * What an answer means for the others. `done` and `refused`: they go on. `run`: a run was in the way, so all wait for its end.
 * `stop`: Google or the app didn't do it, and wouldn't do the next one either. `notYetMs`: nothing was begun, and it may be
 * sent again after that time.
 */
export type LineAnswer = "done" | "refused" | "run" | "stop" | { notYetMs: number };

/** All of them, the one on its way first. */
export function inLine<C extends { n: number }>({ going, waiting }: ClickLine<C>): C[] {
  return going === null ? [...waiting] : [going, ...waiting];
}

/** Sends the next one when nothing is in its way. */
function goOn<C extends { n: number }>(line: ClickLine<C>): ClickLine<C> {
  const [next, ...waiting] = line.waiting;
  if (line.going !== null) return line;
  // What held back those before says nothing of the next click.
  if (next === undefined) return { ...line, runGoing: false, pause: null };
  const isHeld = line.runGoing || line.pause !== null || (line.leaving !== null && line.leaving.after !== next.n);
  return isHeld ? line : { ...line, going: { ...next }, waiting };
}

/** At the end of the line. `runGoing`: a run is known to be going. */
export function joined<C extends { n: number }>(line: ClickLine<C>, click: C, runGoing: boolean): ClickLine<C> {
  return goOn({ ...line, waiting: [...line.waiting, click], runGoing: line.runGoing || runGoing });
}

/** Takes one out that waits. `click` is null for one that is on its way or isn't there: then nothing changes. */
export function takenBack<C extends { n: number }>(
  line: ClickLine<C>,
  n: number,
): { line: ClickLine<C>; click: C | null } {
  const click = line.waiting.find((c) => c.n === n) ?? null;
  if (click === null) return { line, click };
  return { line: goOn({ ...line, waiting: line.waiting.filter((c) => c !== click) }), click };
}

/** The one on its way was answered. `back`: those that aren't done and aren't in the line any more, that one first. */
export function lineAnswered<C extends { n: number }>(
  line: ClickLine<C>,
  answer: LineAnswer,
): { line: ClickLine<C>; back: C[] } {
  const { going, waiting } = line;
  if (going === null) return { line, back: [] };
  const again = { ...line, going: null, waiting: [going, ...waiting] };
  switch (answer) {
    case "done":
    case "refused":
      return { line: goOn({ ...line, going: null }), back: answer === "done" ? [] : [going] };
    case "run":
      return { line: { ...again, runGoing: true }, back: [] };
    case "stop":
      return { line: EMPTY_LINE, back: [going, ...waiting] };
    default:
      return { line: { ...again, pause: { ms: Math.max(PAUSE_MS, answer.notYetMs) } }, back: [] };
  }
}

export function runOver<C extends { n: number }>(line: ClickLine<C>): ClickLine<C> {
  return goOn({ ...line, runGoing: false });
}

export function pauseOver<C extends { n: number }>(line: ClickLine<C>): ClickLine<C> {
  return goOn({ ...line, pause: null });
}

/** Quit, once the one that is on its way now is saved, or the way back from it. */
export function setLeaving<C extends { n: number }>(line: ClickLine<C>, leaving: boolean): ClickLine<C> {
  return goOn({ ...line, leaving: leaving ? { after: line.going?.n ?? null } : null });
}
