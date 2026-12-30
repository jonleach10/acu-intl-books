// The dialog after a Start that Amazon's sign-in held back: Sign In Now, Run Without Amazon or Cancel.
// A modal <dialog>, so the keyboard stays in it; Escape is Cancel. It draws what amazon-panel.ts says.

import { useEffect, useRef } from "react";
import type { Amazon } from "./useAmazon";

export function AmazonDialog({ amazon }: { amazon: Amazon }) {
  const { view, choose } = amazon;
  const ref = useRef<HTMLDialogElement>(null);
  const open = view.dialog !== null;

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
      aria-labelledby="amazon-dialog-h"
      onCancel={(e) => {
        e.preventDefault();
        choose("cancel");
      }}
    >
      {view.dialog && (
        <>
          <h2 id="amazon-dialog-h" className="card-title">
            {view.dialog.title}
          </h2>
          <p>{view.dialog.body}</p>
          <div className="run-actions amazon-dialog__actions">
            {view.dialog.buttons.map((b) => (
              <button
                key={b.action}
                type="button"
                className={`btn ${b.primary ? "btn--primary" : "btn--secondary"}`}
                onClick={() => choose(b.action)}
              >
                {b.label}
              </button>
            ))}
          </div>
        </>
      )}
    </dialog>
  );
}
