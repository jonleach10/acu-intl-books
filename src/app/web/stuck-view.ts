// The stuck panel, as a pure view model: what a problem the server kept shows under a run's result, a refused start,
// a Start that is unavailable, the Amazon notice or a failed read of the months or the log. The server words what is
// stuck, what is kept and what still works; the headings, the order, which of two panels shows and the way to Report a
// Problem are here. No DOM types here, so the tests run it on Node.

import type { StuckView } from "../api";
import { REPORT_ADDRESS, reportAddress } from "./pages";

/** GET /api/problems/:id's answer. `status` is null when the server didn't answer: a 404 says the problem is gone. */
export type StuckAnswer =
  { state: "shown"; view: StuckView } | { state: "failed"; message: string; status: number | null };

export interface StuckPanelView {
  /** What stopped; null when the server couldn't say. */
  title: string | null;
  /** What is stuck, in a sentence; null when the notice right above says it, among other words too. */
  stuck: string | null;
  /** What was done is kept, then what still works. */
  blocks: { heading: string; sentences: string[] }[];
  /** The way to support. `primary` when trying again won't help, so it is what to do next. */
  report: { label: string; address: string; primary: boolean };
}

export const REPORT_LABEL = "Report a Problem";
const DONE = "What Was Done";

/**
 * `retry`: the screen has its own button that tries again, as the months screen has Read Again. `kept`: what can be said
 * of what was done when the server can't say what is stuck. `said`: the notice right above the panel.
 */
export function stuckPanelView(
  answer: StuckAnswer,
  opts: { retry?: boolean; kept?: string | null; said?: string | null } = {},
): StuckPanelView {
  if (answer.state === "failed") {
    return {
      title: null,
      stuck: answer.message,
      blocks: opts.kept ? [{ heading: DONE, sentences: [opts.kept] }] : [],
      report: { label: REPORT_LABEL, address: REPORT_ADDRESS, primary: false },
    };
  }
  const { view } = answer;
  return {
    title: view.title,
    stuck: opts.said?.includes(view.stuck) ? null : view.stuck,
    blocks: [
      { heading: DONE, sentences: [view.kept] },
      ...(view.works.length > 0 ? [{ heading: "What Still Works", sentences: view.works }] : []),
    ],
    report: {
      label: REPORT_LABEL,
      address: reportAddress(view.problemId),
      primary: !view.canStartAgain && opts.retry !== true,
    },
  };
}

/**
 * Report a Problem beside a sentence, with no panel. `name` tells it from the sidebar's for a screen reader, once the server
 * has said what the problem is.
 */
export function reportButton(
  problemId: string,
  answer: StuckAnswer | null,
): { label: string; name: string | null; address: string } {
  const name = answer?.state === "shown" ? `${REPORT_LABEL}: ${answer.view.title}` : null;
  return { label: REPORT_LABEL, name, address: reportAddress(problemId) };
}

/** Another panel on the screen: its problem, and that problem's answer once it is here. */
export interface OtherPanel {
  problemId: string | null;
  answer: StuckAnswer | null;
}

/**
 * Whether a panel shows beside the others. One failure has one panel: for the same reason, which is the server's one
 * sentence for it, the other one shows, and the notice above this one says enough. It waits until the others' reasons
 * are known, so it doesn't come and go.
 */
export function showsBeside(answer: StuckAnswer, others: readonly OtherPanel[]): boolean {
  return others.every(({ problemId, answer: other }) => {
    if (problemId === null) return true;
    if (other === null) return false;
    return other.state === "failed" || answer.state === "failed" || other.view.stuck !== answer.view.stuck;
  });
}

/** What the run panel shows, as run-panel.ts gives it. A panel elsewhere waits until an ended run's problem is known. */
export interface RunProblems {
  stuck: { problemId: string } | null;
  unavailable: string | null;
  settled: boolean;
}

/**
 * The Months page's two cards for runs as one, for what comes after them. The app follows one run at a time, so one of them
 * has it. Only the run panel says that nothing can start. With a refused start on one card and a failed run on the other,
 * both have a problem: the run panel's then takes the free second place.
 */
export function bothCards(receipts: RunProblems, panel: RunProblems): RunProblems {
  const second = receipts.stuck === null ? null : (panel.stuck?.problemId ?? null);
  return {
    stuck: receipts.stuck ?? panel.stuck,
    unavailable: panel.unavailable ?? second,
    settled: receipts.settled && panel.settled,
  };
}

/** A problem to show elsewhere on the run panel's page, and the run panel's own, which come before it. */
export interface BesideRun {
  problemId: string | null;
  besides: [string | null, string | null];
}

function besideRun(problemId: string | null, run: RunProblems): BesideRun {
  return { problemId: run.settled ? problemId : null, besides: [run.stuck?.problemId ?? null, run.unavailable] };
}

/**
 * The problem to show under the Amazon notice. A page Amazon showed during a run is the run's problem too: it shows
 * once, under the run's result, where what the run did is.
 */
export function amazonProblem(amazon: string | null, run: RunProblems): BesideRun {
  return besideRun(amazon === run.stuck?.problemId ? null : amazon, run);
}

/** The problem to show under months that couldn't be read. */
export function monthsProblem(months: string | null, run: RunProblems): BesideRun {
  return besideRun(months, run);
}

/**
 * The problem the sidebar's Report a Problem opens on once this panel has shown: the one to report for it. The log's
 * panel is on a page with no run panel, so it shows also when a run had just met the same, and the run's is then the one
 * that says what the admin was doing.
 */
export function metProblem(answer: StuckAnswer | null): string | null {
  return answer?.state === "shown" ? answer.view.sameAs : null;
}
