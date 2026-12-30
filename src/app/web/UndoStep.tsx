// The open undo of a save, where the save was made: what it would put back, and its confirm. A group, not a form: on a
// bank line it stands in the line's own form. It draws what click-undo.ts says and decides nothing itself.

import { type Ref, useId } from "react";
import type { UndoStepNow } from "./click-undo";
import { ChangeLists } from "./Undo";

interface UndoStepProps {
  step: UndoStepNow;
  /** Something else beside it has the primary button. */
  isQuiet?: boolean;
  title: Ref<HTMLHeadingElement>;
  /** The confirm, or Try Again after a look that failed. */
  onUndo: () => void;
  onCancel: () => void;
}

export function UndoStep({ step, isQuiet = false, title, onUndo, onCancel }: UndoStepProps) {
  const headingId = useId();
  const whyId = useId();
  return (
    <div className="undo-box item-step" role="group" aria-labelledby={headingId}>
      <h3 id={headingId} className="undo-box__title" tabIndex={-1} ref={title}>
        {step.title}
      </h3>
      {step.nothing && <p>{step.nothing}</p>}
      <ChangeLists lists={step.lists} />
      {step.progress && (
        <p className="muted" aria-hidden="true">
          {step.progress}
        </p>
      )}
      <div className="item-buttons">
        {step.confirm && (
          <button
            type="button"
            className={isQuiet ? "btn btn--secondary" : "btn btn--primary"}
            aria-disabled={step.inert || undefined}
            aria-describedby={step.why ? whyId : undefined}
            onClick={onUndo}
          >
            {step.confirm}
          </button>
        )}
        <button
          type="button"
          className="btn btn--secondary"
          aria-disabled={step.sending || undefined}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
      {step.why && (
        <p id={whyId} className="muted-note">
          {step.why}
        </p>
      )}
    </div>
  );
}
