// The button that opens a month of a finished year for changes, or closes it, with its confirm and what came of it. It
// draws what open-month-view.ts says and decides nothing itself.

import { type RefObject, useEffect, useId, useRef } from "react";
import type { OpenMonthView, OpenStepView } from "./open-month-view";
import { ReportButton, type StuckPanelLinks } from "./StuckPanel";
import type { OpenMonthClicks } from "./useOpenMonth";

interface OpenMonthProps {
  view: OpenMonthView;
  clicks: OpenMonthClicks;
  links: StuckPanelLinks;
}

export function OpenMonth({ view, clicks, links }: OpenMonthProps) {
  const { alert, result, button, step } = view;
  const whyId = useId();
  // The button goes for its confirm and comes back after it, and the focus with it.
  const title = useRef<HTMLHeadingElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const isOpen = step !== null;
  const wasOpen = useRef(isOpen);
  useEffect(() => {
    if (wasOpen.current !== isOpen) (isOpen ? title : back).current?.focus();
    wasOpen.current = isOpen;
  }, [isOpen]);

  return (
    <div>
      {alert && (
        <>
          <p className="notice" role="alert">
            {alert.message}
          </p>
          <ReportButton problemId={alert.problemId} links={links} />
        </>
      )}
      {result && (
        <p className="notice" role="status">
          {result}
        </p>
      )}
      {button && (
        <div className="month-open">
          <button
            type="button"
            className={button.step === "close" ? "btn btn--primary" : "btn btn--secondary"}
            aria-disabled={button.why !== null || undefined}
            aria-describedby={button.why ? whyId : undefined}
            ref={back}
            onClick={() => button.why === null && clicks.press(button.step)}
          >
            {button.label}
          </button>
          {(button.why ?? button.note) && (
            <span id={whyId} className="muted-note">
              {button.why ?? button.note}
            </span>
          )}
        </div>
      )}
      {step && <Confirm step={step} clicks={clicks} title={title} />}
    </div>
  );
}

interface ConfirmProps {
  step: OpenStepView;
  clicks: OpenMonthClicks;
  title: RefObject<HTMLHeadingElement | null>;
}

function Confirm({ step, clicks, title }: ConfirmProps) {
  const headingId = useId();
  const whyId = useId();
  return (
    <section className="card month-step" aria-labelledby={headingId}>
      <h2 id={headingId} className="card-title" tabIndex={-1} ref={title}>
        {step.title}
      </h2>
      <div role="status">
        {step.says.map((sentence) => (
          <p key={sentence}>{sentence}</p>
        ))}
        {step.changes.length > 0 && (
          <ul>
            {step.changes.map((change, i) => (
              <li key={i}>{change}</li>
            ))}
          </ul>
        )}
        {step.first && <p className="notice">{step.first}</p>}
        {step.then && <p>{step.then}</p>}
      </div>
      <div className="item-buttons">
        <button
          type="button"
          className="btn btn--primary"
          aria-disabled={step.sending || step.why !== null || undefined}
          aria-describedby={step.why ? whyId : undefined}
          onClick={() => step.why === null && clicks.confirm()}
        >
          {step.confirm}
        </button>
        <button
          type="button"
          className="btn btn--secondary"
          aria-disabled={step.sending || undefined}
          onClick={clicks.cancel}
        >
          {step.cancel}
        </button>
        {step.why && (
          <span id={whyId} className="muted-note">
            {step.why}
          </span>
        )}
      </div>
    </section>
  );
}
