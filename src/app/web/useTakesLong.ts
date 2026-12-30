// The timer for something on its way whose words change when it takes long. When that is, the view model says. The shell's
// hooks use it, so it goes on when the admin leaves the page.

import { useEffect } from "react";

/** `tell` gets the number of the one that has taken so long. It has to stay the same function. */
export function useTakesLong(going: { n: number; afterMs: number } | null, tell: (n: number) => void): void {
  const { n, afterMs } = going ?? {};
  useEffect(() => {
    if (n === undefined) return;
    const timer = setTimeout(() => tell(n), afterMs);
    return () => clearTimeout(timer);
  }, [n, afterMs, tell]);
}
