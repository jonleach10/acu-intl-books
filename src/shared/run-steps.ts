// A writing run's steps. A run is a list of named steps. Between steps, never inside one,
// it checks whether someone asked it to stop and whether it still holds the run lock, so a run stops only
// at a step boundary and what it did is kept. A long step may ask for the stop itself, between two pieces of its work, and
// end early: then the run ends in that step. It tells what happens as events, which the CLI prints and the
// app streams to its screen. The caller takes the lock before and releases it after. The app hears of problems
// apart from the events: the error a step threw goes to `onError`, never into an event, and
// a step's `note` says what support should know while the run goes on.

import { scrubBankIds } from "./bank-ids";
import type { ProblemCode } from "./problem-report/codes";
import { LOCK_STOP_MESSAGE, type HeldLock } from "./run-lock/lock";

/** How a run ended. */
export type Outcome = "finished" | "stopped" | "failed" | "lost-lock";

export type RunEvent =
  | { type: "step"; n: number; of: number; name: string }
  /** A line of the run's output, with any bank identifier scrubbed. */
  | { type: "line"; text: string }
  /** The step is on piece `n` of `of`, such as a "receipt", and a stop ends the run after that one. */
  | { type: "progress"; n: number; of: number; piece: string }
  /** Someone asked the run to stop; it stops after this step, or after the piece of it that it is on. */
  | { type: "stopping" }
  | { type: "done"; outcome: Outcome; counts: Record<string, number>; message?: string };

/** The problems a step can note without stopping the run. A new one joins with its ticket. */
export type NoteCode = Extract<ProblemCode, "amazon-invoices-unreadable" | "amazon-unexpected-page">;

/**
 * What a step can do besides its work: say something, count what it did, note a problem, and let itself be stopped between
 * two pieces of its work.
 */
export interface StepContext {
  line(text: string): void;
  count(name: string, n: number): void;
  /**
   * Something support should know while the run goes on: `n` of something couldn't be done, such as Amazon invoices
   * that couldn't be read, or steps an unknown Amazon page ended. A count that isn't a whole number above 0 is ignored.
   */
  note(code: NoteCode, n: number): void;
  /**
   * An error the step got over: the run goes on, and the app keeps the error as a problem. The step says itself, in a line,
   * what it left undone.
   */
  caught(err: unknown): void;
  /** What the run did, in whole sentences, for a run whose counts say too little. Told only when the run finishes. */
  result(text: string): void;
  /**
   * Whether the run was told to stop. Ask only before a piece of work that is left, and once it says yes begin no other:
   * the run then ends as stopped in this step, and no later step starts.
   */
  shouldStop(): boolean;
  /**
   * Said before each piece of the work: it is number `n` of `of`. `piece` is what one is called, such as "receipt". Only
   * for a step that asks `shouldStop` between two, since the screen says that a stop comes after this piece.
   */
  progress(n: number, of: number, piece: string): void;
}

/** Which step: its number, out of how many, and its name. */
export interface StepAt {
  n: number;
  of: number;
  name: string;
}

export interface Step {
  name: string;
  /**
   * For a step after the run's own work is done: with the run lock lost it starts all the same, so the run ends as what it
   * did. It asks for the lock itself before it writes, and says in a line what it then leaves undone.
   */
  asksForLock?: true;
  run(ctx: StepContext): Promise<void>;
}

export interface RunResult {
  outcome: Outcome;
  counts: Record<string, number>;
  message?: string;
}

/**
 * Starts the steps. `stop` asks the run to stop after the step it is in, or inside it when that step asks for a stop
 * itself; `done` resolves when it has. `beforeDone`
 * runs once the steps end and before the `done` event: the app's run writes its log's `run finished` there. It
 * never changes the outcome; if it throws, the run still ends as it would have. `onError` gets the error a step threw,
 * the object itself, before the run ends failed; `onNote` gets a step's note, and `onCaught` an error it got over. None of
 * them reaches an event, and none can change how the run ends.
 */
export function startSteps(
  steps: readonly Step[],
  opts: {
    lock: Pick<HeldLock, "step">;
    emit: (event: RunEvent) => void;
    beforeDone?: (result: RunResult) => Promise<void>;
    onError?: (err: unknown, step: StepAt) => void;
    onNote?: (code: NoteCode, n: number, step: StepAt) => void;
    onCaught?: (err: unknown, step: StepAt) => void;
  },
): { stop(): void; done: Promise<RunResult> } {
  const counts: Record<string, number> = {};
  // Telling what happens never fails the run: what the steps write matters more than who hears of it.
  const tell = (listener: () => void): void => {
    try {
      listener();
    } catch {
      // The listener's own problem; the run goes on.
    }
  };
  const emit = (event: RunEvent): void => tell(() => opts.emit(event));
  let current: StepAt | null = null;
  let said: string | undefined;
  let stopping = false;
  /** A step asked and was told to stop, so it left some of its work. */
  let isCutShort = false;
  const ctx: StepContext = {
    line: (text) => emit({ type: "line", text: scrubBankIds(text) }),
    count: (name, n) => {
      counts[name] = (counts[name] ?? 0) + n;
    },
    note: (code, n) => {
      const at = current;
      if (at === null || !Number.isSafeInteger(n) || n <= 0) return;
      tell(() => opts.onNote?.(code, n, at));
    },
    caught: (err) => {
      const at = current;
      if (at !== null) tell(() => opts.onCaught?.(err, at));
    },
    result: (text) => {
      said = scrubBankIds(text);
    },
    shouldStop: () => {
      isCutShort ||= stopping;
      return stopping;
    },
    progress: (n, of, piece) => emit({ type: "progress", n, of, piece }),
  };

  let ended = false;
  const of = steps.length;

  const run = async (): Promise<RunResult> => {
    for (const [i, step] of steps.entries()) {
      const n = i + 1;
      if (stopping) return { outcome: "stopped", counts, message: stoppedMessage("after", i, of) };
      const status = await opts.lock.step(`${n} of ${of}: ${step.name}`);
      if (status !== "held" && !step.asksForLock)
        return { outcome: "lost-lock", counts, message: LOCK_STOP_MESSAGE[status] };
      emit({ type: "step", n, of, name: step.name });
      const at: StepAt = { n, of, name: step.name };
      current = at;
      try {
        await step.run(ctx);
      } catch (err) {
        tell(() => opts.onError?.(err, at));
        const reason = err instanceof Error ? err.message : String(err);
        return { outcome: "failed", counts, message: scrubBankIds(`Step ${n} of ${of} failed: ${reason}`) };
      } finally {
        current = null;
      }
      // Here, since after the last step nothing else would say that it isn't finished.
      if (isCutShort) return { outcome: "stopped", counts, message: stoppedMessage("in", n, of) };
    }
    return { outcome: "finished", counts, ...(said === undefined ? {} : { message: said }) };
  };

  const done = run().then(async (result) => {
    try {
      await opts.beforeDone?.(result);
    } catch {
      // The run's outcome stands; the caller says what went wrong.
    }
    ended = true;
    emit({ type: "done", ...result });
    return result;
  });
  return {
    // A stop that comes after the run ended (the admin pressed Stop as it finished) is ignored: `done` stays
    // the run's last event.
    stop: () => {
      if (stopping || ended) return;
      stopping = true;
      emit({ type: "stopping" });
    },
    done,
  };
}

/** `where` it stopped: after step `n`, 0 when none had begun, or in it. */
function stoppedMessage(where: "after" | "in", n: number, of: number): string {
  return n === 0 ? "Stopped before its first step." : `Stopped ${where} step ${n} of ${of}. What it did is kept.`;
}
