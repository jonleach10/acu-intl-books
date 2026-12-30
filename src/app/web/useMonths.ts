// The app's one read of the months, kept by the shell: the list, a month's page and the sidebar's count all show it, so
// they never disagree. It reads on load, after a run ends, here or elsewhere (`readCount`), when the window comes back
// into focus (at most every 30 seconds), when the admin comes back to the months, and with Read Again. A read again keeps
// what is on screen until the new one arrives, and when it fails too.

import { useCallback, useEffect, useRef, useState } from "react";
import type { MonthsView } from "../api";
import { APP_NOT_RUNNING, refusal } from "./http";
import { afterFailure, type MonthsRead, type ReadFailure, readOnFocus } from "./months-view";

export interface KeptMonths {
  read: MonthsRead;
  readAgain: () => void;
  /** The months screen opened: it reads again, unless the first read is still to be sent. */
  opened: () => void;
}

export function useMonths(readCount: number): KeptMonths {
  const [read, setRead] = useState<MonthsRead>({ state: "loading" });
  const [reads, setReads] = useState(0);
  const lastReadAt = useRef<number | null>(null);

  useEffect(() => {
    lastReadAt.current = Date.now();
    // An answer that comes after a newer read was sent is passed over: it can hold the months from before a run ended.
    let newest = true;
    const show = (next: MonthsRead) => {
      if (newest) setRead(next);
    };
    const fail = (failure: ReadFailure) => {
      if (newest) setRead((read) => afterFailure(read, failure));
    };
    fetch("/api/months")
      .then(async (res) => {
        if (res.ok) return show({ state: "shown", view: (await res.json()) as MonthsView, failure: null });
        const { error: message, problemId } = await refusal(res);
        fail({ message, problemId });
      })
      .catch(() => fail({ message: APP_NOT_RUNNING }));
    return () => {
      newest = false;
    };
  }, [readCount, reads]);

  const readAgain = useCallback(() => setReads((n) => n + 1), []);
  const opened = useCallback(() => {
    if (lastReadAt.current !== null) readAgain();
  }, [readAgain]);

  useEffect(() => {
    const onFocus = () => {
      if (readOnFocus(lastReadAt.current, Date.now())) readAgain();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [readAgain]);

  return { read, readAgain, opened };
}
