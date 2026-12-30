// The question after Quit while receipts are still being saved: keep the app open, or quit without them. A modal <dialog>,
// so the keyboard stays in it; Escape keeps the app open. It draws what receipts-view.ts says.

import { useEffect, useRef } from "react";
import type { QuitClicks } from "./useReceipts";

export function QuitDialog({ quitting }: { quitting: QuitClicks }) {
  const { question, stay, leave } = quitting;
  const ref = useRef<HTMLDialogElement>(null);
  const open = question !== null;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="modal amazon-dialog"
      aria-labelledby="quit-dialog-h"
      onCancel={(e) => {
        e.preventDefault();
        stay();
      }}
    >
      {question && (
        <>
          <h2 id="quit-dialog-h" className="card-title">
            {question.title}
          </h2>
          {question.says && <p>{question.says}</p>}
          <div className="run-actions amazon-dialog__actions">
            <button type="button" className="btn btn--primary" onClick={stay}>
              {question.stay}
            </button>
            {question.leave && (
              <button type="button" className="btn btn--secondary" onClick={leave}>
                {question.leave}
              </button>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
