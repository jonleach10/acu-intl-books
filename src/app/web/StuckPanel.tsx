// The stuck panel: what is stuck, that what was done is kept, what still works, and the way to Report a Problem. It
// draws what stuck-view.ts says and decides nothing itself. Its live region is there before the problem is, so a screen
// reader says what came.

import { useEffect, useId } from "react";
import { metProblem, reportButton, showsBeside, stuckPanelView } from "./stuck-view";
import { type StuckPanelLinks, useStuck } from "./useStuck";

export type { StuckPanelLinks };

export interface StuckPanelProps {
  /** The problem to show; null for none. */
  problemId: string | null;
  links: StuckPanelLinks;
  /** The problems of the screen's panels that come before this one: for the same reason, only theirs show. */
  besides?: readonly [string | null, (string | null)?];
  /** The screen has its own button that tries again. */
  retry?: boolean;
  /** What to say was done when the server can't say what is stuck. */
  kept?: string | null;
  /** The notice right above the panel, which the panel doesn't repeat. */
  said?: string | null;
  /** The heading's level, under the heading the panel sits in. */
  level: 2 | 3;
}

export function StuckPanel({ problemId, links, besides = [null], retry, kept, said, level }: StuckPanelProps) {
  const [first, second = null] = besides;
  const answer = useStuck(problemId);
  const others = [
    { problemId: first, answer: useStuck(first) },
    { problemId: second, answer: useStuck(second) },
  ];
  const headingId = useId();
  const shown = answer !== null && showsBeside(answer, others) ? answer : null;
  const view = shown && stuckPanelView(shown, { retry, kept, said });
  const Heading = level === 2 ? "h2" : "h3";

  const { onReport, onMet } = links;
  const met = metProblem(shown);
  useEffect(() => {
    if (met !== null) onMet(met);
  }, [met, onMet]);

  return (
    <div className="stuck-live" role="status">
      {view && (
        <section className="stuck" aria-labelledby={view.title === null ? undefined : headingId}>
          {view.title !== null && (
            <Heading id={headingId} className="stuck__title">
              {view.title}
            </Heading>
          )}
          {view.stuck !== null && <p>{view.stuck}</p>}
          {view.blocks.length > 0 && (
            <dl className="stuck__blocks">
              {view.blocks.map(({ heading, sentences }) => (
                <div key={heading}>
                  <dt className="label">{heading}</dt>
                  {sentences.map((sentence) => (
                    <dd key={sentence}>{sentence}</dd>
                  ))}
                </div>
              ))}
            </dl>
          )}
          <a
            className={`btn ${view.report.primary ? "btn--primary" : "btn--secondary"}`}
            href={view.report.address}
            onClick={(event) => onReport(event, view.report.address)}
          >
            {view.report.label}
          </a>
        </section>
      )}
    </div>
  );
}

/**
 * The way to Report a Problem alone, beside a sentence that says the rest: that a click failed, or a read of what is on
 * the page. Nothing when no problem was kept.
 */
export function ReportButton({ problemId, links }: { problemId: string | undefined; links: StuckPanelLinks }) {
  const answer = useStuck(problemId ?? null);
  const met = metProblem(answer);
  const { onReport, onMet } = links;
  useEffect(() => {
    if (met !== null) onMet(met);
  }, [met, onMet]);
  if (problemId === undefined) return null;
  const { label, name, address } = reportButton(problemId, answer);
  return (
    <a
      className="btn btn--secondary report-button"
      href={address}
      aria-label={name ?? undefined}
      onClick={(event) => onReport(event, address)}
    >
      {label}
    </a>
  );
}
