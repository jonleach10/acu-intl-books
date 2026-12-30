// Reads a month's closed items once their fold is open, again whenever the months were read again, as after a click or a
// run, and on Try Again. What the fold shows comes from closed-view.ts.

import { useCallback, useEffect, useState } from "react";
import type { ClosedItemsView, MonthsView } from "../api";
import { type ClosedRead, notRead } from "./closed-view";
import { APP_NOT_RUNNING, refusal } from "./http";

export function useClosedItems(
  month: string,
  open: boolean,
  view: MonthsView,
): { read: ClosedRead; readAgain: () => void } {
  const [read, setRead] = useState<ClosedRead>(notRead);
  const [reads, setReads] = useState(0);

  useEffect(() => {
    if (!open) return;
    // An answer that comes after a newer read was sent is passed over.
    let newest = true;
    const show = (next: (before: ClosedRead) => ClosedRead) => {
      if (newest) setRead(next);
    };
    const failed = (message: string, problemId?: string) => show(({ list }) => ({ list, failure: message, problemId }));
    fetch(`/api/items/closed?month=${encodeURIComponent(month)}`)
      .then(async (res) => {
        if (!res.ok) {
          const { error, problemId } = await refusal(res);
          return failed(error, problemId);
        }
        const list = (await res.json()) as ClosedItemsView;
        show(() => ({ list, failure: null }));
      })
      .catch(() => failed(APP_NOT_RUNNING));
    return () => {
      newest = false;
    };
  }, [month, open, view, reads]);

  const readAgain = useCallback(() => setReads((n) => n + 1), []);
  return { read, readAgain };
}
