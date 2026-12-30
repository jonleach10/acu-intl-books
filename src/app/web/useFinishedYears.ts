// Reads a finished year once somebody opens it, or opens one of its months, and again whenever the months were read again.
// Which years, and what to show, come from finished-view.ts. The shell keeps it, since a bank line of a month that is open
// for changes is saved as any other is (useLineForm.ts).

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FinishedYearView, MonthsView } from "../api";
import { afterYearFailure, type YearRead, yearsToRead } from "./finished-view";
import { APP_NOT_RUNNING, refusal } from "./http";
import type { ReadFailure } from "./months-view";

export interface FinishedYears {
  reads: Readonly<Record<number, YearRead | undefined>>;
  /** The years that are open on the Months page. */
  open: readonly number[];
  press: (year: number) => void;
  /** The month the address asks for; null for the list of months, and on any other page. */
  ask: (month: string | null) => void;
  readAgain: () => void;
}

export function useFinishedYears(view: MonthsView | null): FinishedYears {
  const [open, setOpen] = useState<readonly number[]>([]);
  const [asked, ask] = useState<string | null>(null);
  const [reads, setReads] = useState<FinishedYears["reads"]>({});
  const [again, setAgain] = useState(0);
  const years = useMemo(() => yearsToRead(view, open, asked), [view, open, asked]);

  useEffect(() => {
    // An answer that comes after a newer read was sent is passed over.
    let newest = true;
    const show = (year: number, next: (before: YearRead | undefined) => YearRead) => {
      if (newest) setReads((all) => ({ ...all, [year]: next(all[year]) }));
    };
    for (const year of years) {
      const failed = (failure: ReadFailure) => show(year, (before) => afterYearFailure(before, failure));
      fetch(`/api/years/${year}`)
        .then(async (res) => {
          if (res.ok) {
            const view = (await res.json()) as FinishedYearView;
            return show(year, () => ({ state: "shown", view, failure: null }));
          }
          const { error: message, problemId } = await refusal(res);
          failed({ message, problemId });
        })
        .catch(() => failed({ message: APP_NOT_RUNNING }));
    }
    return () => {
      newest = false;
    };
  }, [years, again]);

  const press = useCallback(
    (year: number) => setOpen((all) => (all.includes(year) ? all.filter((y) => y !== year) : [...all, year])),
    [],
  );
  const readAgain = useCallback(() => setAgain((n) => n + 1), []);
  return { reads, open, press, ask, readAgain };
}
