// The undo of a save from where it was made, a bank line's form or the Rules page, pure: what each answer means and what
// the open step shows. It takes two requests, as the Runs page's does (undo-view.ts): the preview, which writes nothing,
// then the confirm with that preview's digest. line-form.ts and rule-form.ts keep it among their clicks (clicks.ts), in
// the place of the save it undoes, and send-undo.ts sends it. No DOM types here, so the tests run it on Node.

import type { UndoBody, UndoDone, UndoPreview, UndoRefused } from "../api";
import type { OneClick } from "./clicks";
import { APP_NOT_RUNNING } from "./http";
import { type ChangeList, doneLists, LOOKING, previewLists, READY, UNDO_CHANGE, UNDOING } from "./undo-view";

/** What a save was of, in the words that tell the admin to look at it. */
export type SavedThing = "line" | "rule" | "Cash tab";

export type UndoEnd =
  /** The preview is there. `changed`: the server's sentence when it took the place of the one that was confirmed. */
  | { is: "asks"; changed: string | null }
  | { is: "undone"; done: UndoDone }
  /** `unsure`: part of it may be undone. */
  | { is: "failed"; message: string; unsure: boolean; problemId?: string };

/** `S` is the save it undoes, which Cancel shows again. */
export interface UndoClick<S> extends OneClick<UndoEnd> {
  do: "undo";
  of: S;
  change: string;
  /** What it would put back, once that is known. */
  preview: UndoPreview | null;
}

export interface UndoAnswer {
  end: UndoEnd;
  preview?: UndoPreview;
}

export interface UndoSend {
  path: string;
  /** Null to look only. */
  body: UndoBody | null;
}

export function undoSend(change: string, digest: string | null): UndoSend {
  return { path: `/api/undo/changes/${encodeURIComponent(change)}`, body: digest === null ? null : { digest } };
}

/** What the server's answer means, to a look or a confirm. */
export function undoneAs(status: number, body: UndoPreview | UndoDone | UndoRefused): UndoAnswer {
  if ("error" in body) {
    const { error: message, preview, problemId } = body;
    if (preview === undefined) return { end: { is: "failed", message, unsure: status >= 500, problemId } };
    // With nothing to undo any more, the preview says that same sentence itself.
    return { end: { is: "asks", changed: message === preview.nothing ? null : message }, preview };
  }
  if ("digest" in body) return { end: { is: "asks", changed: null }, preview: body };
  return { end: { is: "undone", done: body } };
}

/** The app didn't answer. A look writes nothing, but a confirm may have been carried out all the same. */
export function undoUnanswered({ body }: UndoSend, of: SavedThing): UndoAnswer {
  if (body === null) return { end: { is: "failed", message: APP_NOT_RUNNING, unsure: false } };
  const message = `The app didn't answer, so it isn't known whether this was undone. Look at the ${of} before you try again.`;
  return { end: { is: "failed", message, unsure: true } };
}

/** What to read again after an answer to a confirm. */
export function readsAfterUndo({ end }: UndoAnswer): { line: boolean; months: boolean; lock: boolean } {
  const changed = end.is !== "failed" || end.unsure;
  return { line: changed, months: changed, lock: end.is === "failed" };
}

/** What is going on; null once it has ended. */
export function undoProgress({ end, preview }: UndoClick<unknown>): string | null {
  if (end !== null) return null;
  return preview === null ? LOOKING : UNDOING;
}

/** What a screen reader hears once the preview is there. */
export function undoAsksWords({ preview }: UndoClick<unknown>): string {
  return preview?.nothing ?? READY;
}

export interface UndoStepView {
  title: string;
  progress: string | null;
  /** Why there is nothing to confirm. */
  nothing: string | null;
  lists: ChangeList[];
  /** Null while there is nothing to press. It looks again after a look that failed. */
  confirm: string | null;
  /** A click does nothing for now, but the buttons keep the focus. */
  sending: boolean;
}

/** The open step; null once it is undone. */
export function undoStep(click: UndoClick<unknown>): UndoStepView | null {
  const { end, preview } = click;
  if (end?.is === "undone") return null;
  return {
    title: UNDO_CHANGE,
    progress: undoProgress(click),
    nothing: preview?.nothing ?? null,
    lists: preview === null ? [] : previewLists(preview),
    confirm: preview !== null ? preview.confirm : end === null ? null : "Try Again",
    sending: end === null,
  };
}

/** The open step as things stand: `why` says why it can't be confirmed now. */
export type UndoStepNow = UndoStepView & { inert: boolean; why: string | null };

/** `held`: why no click may change anything. `sending`: a click is on its way, this one or another. */
export function undoStepNow(step: UndoStepView, held: string | null, sending: boolean): UndoStepNow {
  return {
    ...step,
    inert: step.sending || held !== null || sending,
    why: held === null || step.sending ? null : `Undo is unavailable. ${held}`,
  };
}

/** What an undo kept, missed or left in the month's folder. What it put back is there to see. */
export function leftByUndo(done: UndoDone): ChangeList[] {
  return doneLists({ ...done, undone: [] });
}
