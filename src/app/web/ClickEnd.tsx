// What came of a click, under what was clicked: the same for an item's buttons and a bank line's save.

import { type RefObject, useEffect, useRef } from "react";
import { ReportButton, type StuckPanelLinks } from "./StuckPanel";

interface ClickEndProps {
  /** What went wrong. */
  alert: string | null;
  /** What the click did. */
  result: string | null;
  at: RefObject<HTMLParagraphElement | null>;
  /** The problem to report, when the click failed. */
  problemId?: string;
  links: StuckPanelLinks;
}

export function ClickEnd({ alert, result, at, problemId, links }: ClickEndProps) {
  return (
    <>
      {alert && (
        <p className="notice item-end" role="alert" tabIndex={-1} ref={at}>
          {alert}
        </p>
      )}
      {alert && <ReportButton problemId={problemId} links={links} />}
      {result && (
        <p className="notice item-end" tabIndex={-1} ref={at}>
          {result}
        </p>
      )}
    </>
  );
}

/**
 * When a click ends, the button that had the focus may be gone, and its place with it: only then does the focus go to
 * what came of the click. `ended` tells one end from the next.
 */
export function useEndFocus(ended: number | null): RefObject<HTMLParagraphElement | null> {
  const end = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (ended !== null && document.activeElement === document.body) end.current?.focus();
  }, [ended]);
  return end;
}
