// The sign-in this Mac had before support went to another account, kept beside the token file until another tool spreadsheet
// is picked. Cancel puts it back, and so does the next launch when the app stopped in between. It holds which spreadsheet
// was picked at the time: once another is, it's never put back, so no stop gives one account the other's spreadsheet.
// Each file is replaced in one move, so a stop at any point leaves a sign-in that works.

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { SetupData } from "./setup";

type KeptSignIn = Pick<SetupData, "keepSignIn" | "hasKeptSignIn" | "restoreSignIn" | "forgetKeptSignIn">;

/** `googleToken` is the data folder's token file. `readPicked` gives the picked tool spreadsheet's ID, or null. */
export function keptSignIn(googleToken: string, readPicked: () => string | null): KeptSignIn {
  const kept = `${googleToken}.before`;
  const replace = (file: string, text: string): void => {
    writeFileSync(`${file}.new`, text, { mode: 0o600 });
    renameSync(`${file}.new`, file);
  };
  const forget = (): void => {
    rmSync(kept, { force: true });
    // Left by a stop while it was being kept.
    rmSync(`${kept}.new`, { force: true });
  };
  return {
    keepSignIn: () => {
      if (existsSync(kept) || !existsSync(googleToken)) return;
      replace(kept, JSON.stringify({ v: 1, picked: readPicked(), signIn: readFileSync(googleToken, "utf8") }));
    },
    hasKeptSignIn: () => existsSync(kept),
    restoreSignIn: () => {
      const before = existsSync(kept) ? parseKept(readFileSync(kept, "utf8")) : null;
      const back = before !== null && before.picked === readPicked();
      if (back) replace(googleToken, before.signIn);
      forget();
      return back;
    },
    forgetKeptSignIn: forget,
  };
}

/** Null for a broken or unknown file: the sign-in in use then stays. */
function parseKept(text: string): { picked: string | null; signIn: string } | null {
  try {
    const raw = JSON.parse(text) as { v?: unknown; picked?: unknown; signIn?: unknown } | null;
    if (raw?.v !== 1 || typeof raw.signIn !== "string") return null;
    return { picked: typeof raw.picked === "string" ? raw.picked : null, signIn: raw.signIn };
  } catch {
    return null;
  }
}
