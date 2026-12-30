// The Months page's cards for runs, and the run panel, one of them: start "Mark rows that need no receipt", follow it month
// by month, and stop it between months. A card has the stuck panel under a run that failed, one that couldn't start, or the
// reason why none can. It draws what run-panel.ts says and decides nothing itself.

import type { ReactNode } from "react";
import { BAR_GOES_MS, type PanelView } from "./run-panel";
import { StuckPanel, type StuckPanelLinks } from "./StuckPanel";
import type { Runs } from "./useRuns";

export function RunPanel({ runs, links }: { runs: Runs; links: StuckPanelLinks }) {
  return (
    <RunCard
      id="run"
      title="No Receipt Needed"
      view={runs.view}
      onStart={() => runs.start("mark-no-receipt")}
      onStop={runs.stop}
      done="Months done"
      above={runs.receipts.stuck?.problemId}
      links={links}
    >
      Marks bank fees, cash withdrawals, payments in and refunds as N/A, one month at a time. Rows already marked stay
      as they are. If you stop it, it stops after the month it's on and keeps what it did.
    </RunCard>
  );
}

interface RunCardProps {
  /** Starts the IDs of what is in it. */
  id: string;
  title: string;
  /** What the run does. */
  children: ReactNode;
  view: PanelView;
  onStart: () => void;
  onStop: () => void;
  /** What its progress counts, for a screen reader. */
  done: string;
  /** The problem the other card shows: for the same reason as its refusal or its notice, only that one shows. */
  above?: string;
  links: StuckPanelLinks;
}

/** One kind of run: what it does, its button, and the run as it goes and as it ended. */
export function RunCard({ id, title, children, view, onStart, onStop, done, above, links }: RunCardProps) {
  const refused = view.stuck?.under === "notice" ? view.stuck.problemId : null;
  const ended = view.stuck?.under === "result" ? view.stuck : null;
  // The reason its button is unavailable, unless the banner or a notice already says it.
  const reason = view.start.reason !== view.banner && view.start.reason !== view.notice ? view.start.reason : null;

  return (
    <section className="card" aria-labelledby={`${id}-h`}>
      <div className="card__head">
        <h2 id={`${id}-h`} className="card-title">
          {title}
        </h2>
      </div>
      <p className="muted-note">{children}</p>

      <div className="run-actions">
        <button
          type="button"
          className="btn btn--primary"
          disabled={view.start.disabled}
          aria-describedby={reason ? `${id}-reason` : undefined}
          onClick={onStart}
        >
          {view.start.label}
        </button>
        {view.stop.shown && (
          <button type="button" className="btn btn--secondary" disabled={view.stop.disabled} onClick={onStop}>
            {view.stop.label}
          </button>
        )}
      </div>
      {reason && (
        <p id={`${id}-reason`} className="muted-note">
          {reason}
        </p>
      )}

      {view.notice && (
        <p className="notice" role="alert">
          {view.notice}
        </p>
      )}
      <StuckPanel
        problemId={refused ?? view.unavailable}
        besides={[ended?.problemId ?? null, above ?? null]}
        said={view.notice}
        links={links}
        level={3}
      />

      <RunFollowed view={view} done={done} links={links} />
    </section>
  );
}

/** A run as it goes and as it ended: its step, its result with the stuck panel, and its lines. */
export function RunFollowed({ view, done, links }: { view: PanelView; done: string; links: StuckPanelLinks }) {
  const ended = view.stuck?.under === "result" ? view.stuck : null;
  return (
    <>
      <div role="status" aria-live="polite">
        {/* Above the bar, so that it stays where it is when a full bar goes. */}
        {view.result && <p className="notice">{view.result}</p>}
        {view.bar && (
          // A new run's bar is a new one: the last run's would glide back to the start.
          <div
            key={view.runId ?? "starting"}
            className={view.bar.goes ? "run-progress run-progress--goes" : "run-progress"}
            style={view.bar.goes ? { animationDuration: `${BAR_GOES_MS}ms` } : undefined}
          >
            {view.progress && <p>{view.progress.text}</p>}
            <div
              className="progress"
              role="progressbar"
              aria-label={done}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={view.bar.percent}
            >
              <span style={{ width: `${view.bar.percent}%` }} />
            </div>
          </div>
        )}
      </div>
      <StuckPanel problemId={ended?.problemId ?? null} kept={ended?.kept} said={view.result} links={links} level={3} />

      {view.lines.length > 0 && (
        <ul className="run-lines" aria-label="What the run did">
          {view.lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
    </>
  );
}
