// The Bank Import screen's side of the server: a chosen file is sent for its preview at once, and the same bytes go again,
// with the preview's digest, when the admin clicks Import. Nothing else here changes anything. What to draw and what to
// send come from bank-import-view.ts, and the import that starts is followed by the shell as any run.
//
// The shell keeps the state and the file (`useKeptImport`), so an admin who looks at another page comes back to the
// preview, and an import on its way is answered whether or not the page is open. The file is in the page's memory only.

import { type Dispatch, type RefObject, useEffect, useMemo, useReducer, useRef } from "react";
import type { FinishPreview, FinishRefused, ImportPreview, ImportRefused, Refused, SupportView } from "../api";
import {
  type BankImportView,
  bankImportView,
  endedImport,
  FILE_UNREAD,
  type ImportAction,
  importReducer,
  type ImportState,
  initialImport,
  isSending,
  needsFinish,
} from "./bank-import-view";
import { APP_NOT_RUNNING, postJson, refusal } from "./http";
import type { Runs } from "./useRuns";

/** What the screen needs of the runs the shell follows. */
export type RunsForImport = Pick<Runs, "importing" | "followImport" | "followFinish" | "refresh">;

/** The Bank Import screen's state, for as long as the app's window is open. */
export interface KeptImport {
  state: ImportState;
  dispatch: Dispatch<ImportAction>;
  /** The chosen file, as it was read when it was chosen. */
  file: RefObject<File | null>;
  /** The newest file sent, by number. */
  newest: RefObject<number>;
}

export function useKeptImport(): KeptImport {
  const [state, dispatch] = useReducer(importReducer, initialImport);
  const file = useRef<File | null>(null);
  const newest = useRef(0);
  return useMemo(() => ({ state, dispatch, file, newest }), [state]);
}

export interface BankImport {
  view: BankImportView;
  choose: (file: File) => void;
  /** Try Again: the same file. */
  again: () => void;
  cancel: () => void;
  /** Import, or Finish the Last Import: whichever is on screen. */
  confirm: () => void;
}

export function useBankImport({ state, dispatch, file, newest }: KeptImport, runs: RunsForImport): BankImport {
  const { importing, followImport, followFinish, refresh } = runs;
  const view = bankImportView(state, importing);
  const { sends, finishes, runSeen, wantsSupport } = view;

  /** Asks for the preview of what `read` gives, and keeps that for Import. */
  const check = (read: () => Promise<File>) => {
    // The file that is on its way stays the one there is.
    if (isSending(state)) return;
    const n = ++newest.current;
    dispatch({ type: "file-sent", n, seen: endedImport(importing) ?? state.seen });
    void (async () => {
      let chosen: File;
      try {
        chosen = await read();
      } catch {
        return dispatch({ type: "preview-failed", n, message: FILE_UNREAD, again: false });
      }
      // Cancelled, or another file was chosen, while this one was read.
      if (n !== newest.current) return;
      file.current = chosen;
      dispatch(await askPreview(n, chosen));
      // A run that is in the way shows its banner now, and not at the next look at the lock.
      refresh();
    })();
  };

  const send = (sending: Promise<Sent>, follow: (runId: string) => void) => {
    dispatch({ type: "import-sent" });
    void sending.then(({ action, runId }) => {
      if (runId !== null) follow(runId);
      dispatch(action);
      if (runId === null) refresh();
    });
  };

  const confirm = () => {
    if (finishes !== null) send(sendFinish(finishes.digest, importing.runId), followFinish);
    else if (sends !== null && file.current !== null)
      send(sendImport(file.current, sends.digest, importing.runId), followImport);
  };

  useEffect(() => {
    if (runSeen) dispatch({ type: "run-seen" });
  }, [runSeen, dispatch]);

  // Also when it reads free again without having read held: the run in the way can end before the next look at the lock.
  const available = !importing.start.disabled;
  const { freeReads } = importing;
  useEffect(() => {
    if (available) dispatch({ type: "start-available" });
  }, [available, freeReads, dispatch]);

  useEffect(() => {
    if (!wantsSupport) return;
    // Without it the refusal still says to call support.
    fetch("/api/support")
      .then(async (res) =>
        res.ok ? dispatch({ type: "support-shown", support: (await res.json()) as SupportView }) : undefined,
      )
      .catch(() => undefined);
  }, [wantsSupport, dispatch]);

  return {
    view,
    choose: (chosen) => check(() => inMemory(chosen)),
    again: () => {
      const { current } = file;
      if (current !== null) check(async () => current);
    },
    cancel: () => {
      // A file that is still being read isn't sent any more. One that Import sent can't be cancelled.
      if (!isSending(state)) newest.current++;
      dispatch({ type: "cancelled" });
    },
    confirm,
  };
}

/** Its bytes, read once: Import sends what was previewed, also when the file on the Mac was changed or moved since. */
async function inMemory(file: File): Promise<File> {
  return new File([await file.arrayBuffer()], file.name, { type: file.type });
}

function formOf(file: File, digest?: string): FormData {
  const body = new FormData();
  body.set("file", file);
  if (digest !== undefined) body.set("digest", digest);
  return body;
}

async function askPreview(n: number, file: File): Promise<ImportAction> {
  try {
    const res = await fetch("/api/import/preview", { method: "POST", body: formOf(file) });
    if (res.ok) {
      const preview = (await res.json()) as ImportPreview;
      if (!needsFinish(preview)) return { type: "preview-shown", n, preview };
      const asked = await askUnfinished();
      return "finish" in asked
        ? { type: "preview-shown", n, preview, finish: asked.finish }
        : { type: "preview-failed", n, ...asked, again: true };
    }
    const { error: message, problemId } = await refusal(res);
    return { type: "preview-failed", n, message, problemId, again: true };
  } catch {
    return { type: "preview-failed", n, message: APP_NOT_RUNNING, again: true };
  }
}

/** What finishing the import that stopped would do, or why the app couldn't say. */
async function askUnfinished(): Promise<{ finish: FinishPreview } | { message: string; problemId?: string }> {
  try {
    const res = await fetch("/api/import/unfinished");
    if (res.ok) return { finish: (await res.json()) as FinishPreview };
    const { error: message, problemId } = await refusal(res);
    return { message, problemId };
  } catch {
    return { message: APP_NOT_RUNNING };
  }
}

/** `runId` is the run it started. */
interface Sent {
  action: ImportAction;
  runId: string | null;
}

/** `beside`: the import the screen follows by now, if any. */
async function sendFinish(digest: string, beside: string | null): Promise<Sent> {
  try {
    const res = await postJson("/api/import/finish", { digest });
    if (res.status === 202) {
      const { runId } = (await res.json()) as { runId: string };
      return { action: { type: "import-started" }, runId };
    }
    const { error: message, preview: finish, problemId } = (await refusal(res)) as Refused & FinishRefused;
    const byRun = res.status === 409 && finish === undefined;
    return { action: { type: "import-refused", message, finish, problemId, byRun }, runId: null };
  } catch {
    return { action: { type: "import-unheard", message: APP_NOT_RUNNING, beside }, runId: null };
  }
}

/** `beside`: as for sendFinish. */
async function sendImport(file: File, digest: string, beside: string | null): Promise<Sent> {
  try {
    const res = await fetch("/api/import", { method: "POST", body: formOf(file, digest) });
    if (res.status === 202) {
      const { runId } = (await res.json()) as { runId: string };
      return { action: { type: "import-started" }, runId };
    }
    const { error: message, preview, problemId } = (await refusal(res)) as Refused & ImportRefused;
    // An import stopped since the file was checked, as on another Mac. Nothing of this one was started.
    if (needsFinish(preview)) {
      const asked = await askUnfinished();
      // Without that answer the file's own preview stays, and another click on Import asks again.
      const answer = "finish" in asked ? { message, preview, finish: asked.finish } : asked;
      return { action: { type: "import-refused", ...answer }, runId: null };
    }
    const byRun = res.status === 409 && preview === undefined;
    return { action: { type: "import-refused", message, preview, problemId, byRun }, runId: null };
  } catch {
    return { action: { type: "import-unheard", message: APP_NOT_RUNNING, beside }, runId: null };
  }
}
