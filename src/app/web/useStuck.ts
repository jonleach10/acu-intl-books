// Reads the stuck view of a problem the server kept, once for each problem. What it shows comes from stuck-view.ts.

import { type MouseEvent, useEffect, useState } from "react";
import type { StuckView } from "../api";
import { APP_NOT_RUNNING, failure } from "./http";
import type { StuckAnswer } from "./stuck-view";

/** What every panel, and every button beside a sentence, gets from the app's shell. */
export interface StuckPanelLinks {
  /** A click on Report a Problem, with the address it opens. */
  onReport: (event: MouseEvent, address: string) => void;
  /** One shows, and this is the problem to report for it: the admin has met it. */
  onMet: (problemId: string) => void;
}

/** Null while there's no problem, or its answer hasn't come. */
export function useStuck(problemId: string | null): StuckAnswer | null {
  const [read, setRead] = useState<{ problemId: string; answer: StuckAnswer } | null>(null);

  useEffect(() => {
    if (problemId === null) return;
    // An answer that comes after the screen went on to another problem is passed over.
    let wanted = true;
    const show = (answer: StuckAnswer) => {
      if (wanted) setRead({ problemId, answer });
    };
    void readStuck(problemId).then(show);
    return () => {
      wanted = false;
    };
  }, [problemId]);

  return read !== null && read.problemId === problemId ? read.answer : null;
}

/** One problem's stuck view, or what the server said when it had none. */
export async function readStuck(problemId: string): Promise<StuckAnswer> {
  try {
    const res = await fetch(`/api/problems/${encodeURIComponent(problemId)}`);
    return res.ok
      ? { state: "shown", view: (await res.json()) as StuckView }
      : { state: "failed", message: await failure(res), status: res.status };
  } catch {
    return { state: "failed", message: APP_NOT_RUNNING, status: null };
  }
}
