// The page the address opens, and the links between pages. pages.ts says which page and which clicks.

import { type MouseEvent, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { linkAddress, pageAt, type PageEntry, staysInApp } from "./pages";

export interface Pages<P extends PageEntry> {
  page: P;
  /** What follows the page's address, such as the problem Report a Problem opens on. */
  search: string;
  /** A click on a page's link in the sidebar. */
  follow: (event: MouseEvent, to: P) => void;
  /** A click on a link inside a screen, to an address with what follows it. */
  go: (event: MouseEvent, address: string) => void;
}

/** `pages` is the app's one list, the same at every call. `leave` goes on with leaving a page, once nothing on it is lost. */
export function usePage<P extends PageEntry>(
  pages: readonly P[],
  leave: RefObject<(then: () => void) => void>,
): Pages<P> {
  const here = useCallback(
    () => ({ page: pageAt(pages, window.location.pathname), search: window.location.search }),
    [pages],
  );
  const [at, setAt] = useState(here);

  useEffect(() => {
    const onBack = () => setAt(here());
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, [here]);

  const left = useRef<Record<string, string>>({});
  const { page } = at;

  const move = useCallback(
    (event: MouseEvent, to: P, address: string) => {
      if (!staysInApp(event, { from: page.address, to: to.address })) return;
      event.preventDefault();
      leave.current(() => {
        left.current[page.address] = window.location.search;
        window.history.pushState(null, "", address);
        setAt(here());
      });
    },
    [page, here, leave],
  );

  const follow = useCallback((event: MouseEvent, to: P) => move(event, to, linkAddress(to, left.current)), [move]);
  const go = useCallback(
    (event: MouseEvent, address: string) => move(event, pageAt(pages, address.split("?")[0]!), address),
    [move, pages],
  );

  return { ...at, follow, go };
}
