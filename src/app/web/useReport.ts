// Report a Problem's side of the server: reads who support is and the problem the report is about, asks for the report's
// preview when report-view.ts wants one, and sends Send to Support, which carries the preview's ID and nothing else, and
// Send Again, which carries the report's name. What to draw and what to ask for come from report-view.ts. The app's shell
// keeps the state, so an answer to either of the two counts also when the admin has left the page. Any other answer is
// only for the page that asked.

import { type Dispatch, useCallback, useEffect, useRef } from "react";
import type {
  ReportPreview,
  ReportPreviewBody,
  ReportSendAgainBody,
  ReportSendBody,
  ReportSent,
  SupportView,
} from "../api";
import { APP_NOT_RUNNING, failure, postJson } from "./http";
import { type ReportAction, type ReportState, reportView, type ReportView, SEND_LATE_MS } from "./report-view";
import { readStuck } from "./useStuck";

export interface Report {
  view: ReportView;
  /** Try Again, when support or the problem couldn't be read. */
  readAgain: () => void;
  type: (words: string) => void;
  include: () => void;
  /** Show the Report, or its Try Again. */
  show: () => void;
  cancel: () => void;
  send: () => void;
  /** Send Again, for the report of this name on this Mac. */
  sendAgain: (reportName: string) => void;
  showAllReports: () => void;
}

export function useReport(state: ReportState, dispatch: Dispatch<ReportAction>): Report {
  const view = reportView(state);

  // Dropped once the admin has left this page: the next one asks for itself.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  const toPage = useCallback(
    (action: ReportAction) => {
      if (here.current) dispatch(action);
    },
    [dispatch],
  );

  const readSupport = useCallback(
    () =>
      ask<SupportView>(
        fetch("/api/support"),
        (support) => toPage({ type: "support-shown", view: support }),
        (message) => toPage({ type: "support-failed", message }),
      ),
    [toPage],
  );
  useEffect(() => void readSupport(), [readSupport]);

  const { wants } = view;
  useEffect(() => {
    if (wants !== null) void readStuck(wants).then((answer) => toPage({ type: "problem-read", answer }));
  }, [wants, toPage]);

  // The newest preview wanted. A change before its time is up puts it off, and asks for the next one instead.
  const wanted = useRef(view.ask);
  useEffect(() => {
    wanted.current = view.ask;
  });
  const n = view.ask?.n ?? null;
  useEffect(() => {
    if (n === null || wanted.current === null) return;
    const { afterMs, body } = wanted.current;
    const timer = setTimeout(() => void preview(n, body), afterMs);
    return () => clearTimeout(timer);

    async function preview(asked: number, about: ReportPreviewBody) {
      await ask<ReportPreview>(
        postJson("/api/problems/report/preview", about),
        (shown) => toPage({ type: "preview-shown", n: asked, preview: shown }),
        (message, status) => toPage({ type: "preview-refused", n: asked, message, status }),
      );
    }
  }, [n, toPage]);

  const previewId = view.sends;
  const send = useCallback(() => {
    if (previewId === null) return;
    dispatch({ type: "send-sent" });
    const late = setTimeout(() => dispatch({ type: "send-late", previewId }), SEND_LATE_MS);
    void ask<ReportSent>(
      postJson("/api/problems/report/send", { previewId } satisfies ReportSendBody),
      (sent) => {
        dispatch({ type: "sent", previewId, sent });
        // The list of reports on this Mac has a new one.
        void readSupport();
      },
      (message, status) => dispatch({ type: "send-refused", previewId, message, status }),
    ).finally(() => clearTimeout(late));
  }, [previewId, dispatch, readSupport]);

  const { nextAgain } = view;
  const sendAgain = useCallback(
    (reportName: string) => {
      if (nextAgain === null) return;
      const about = { n: nextAgain, reportName };
      dispatch({ type: "again-sent", ...about });
      const late = setTimeout(() => dispatch({ type: "again-late", ...about }), SEND_LATE_MS);
      // The list isn't read again: the report's row stays, with the answer in it.
      void ask<ReportSent>(
        postJson("/api/problems/report/send-again", { reportName } satisfies ReportSendAgainBody),
        (sent) => dispatch({ type: "again-answered", ...about, sent }),
        (message, status) => dispatch({ type: "again-refused", ...about, message, status }),
      ).finally(() => clearTimeout(late));
    },
    [nextAgain, dispatch],
  );

  return {
    view,
    readAgain: useCallback(() => {
      dispatch({ type: "support-sent" });
      void readSupport();
    }, [dispatch, readSupport]),
    type: useCallback((words: string) => dispatch({ type: "typed", words }), [dispatch]),
    include: useCallback(() => dispatch({ type: "include-pressed" }), [dispatch]),
    show: useCallback(() => dispatch({ type: "show-pressed" }), [dispatch]),
    cancel: useCallback(() => dispatch({ type: "cancel-pressed" }), [dispatch]),
    send,
    sendAgain,
    showAllReports: useCallback(() => dispatch({ type: "all-reports-pressed" }), [dispatch]),
  };
}

/** `failed` gets the status too; null when the server didn't answer. */
async function ask<T>(
  request: Promise<Response>,
  shown: (answer: T) => void,
  failed: (message: string, status: number | null) => void,
): Promise<void> {
  try {
    const res = await request;
    if (res.ok) shown((await res.json()) as T);
    else failed(await failure(res), res.status);
  } catch {
    failed(APP_NOT_RUNNING, null);
  }
}
