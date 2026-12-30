// One bank line's Category and Tag: what GET /api/lines/:id gives, and what setting them takes and answers. Re-exported
// by src/app/api.ts. Every text is ready to show, but `seen` and the line's `key`, which are never shown.

import type { BankLineWords } from "./items";

/** GET /api/lines/:id. The ID is the line's `key`, as a month's bank line has it. 409 when it is gone. */
export interface LineDetail {
  line: BankLineWords;
  /** "October 2026". */
  month: string;
  /** What to choose from; null when that can't be read, and `missing` says why. */
  choices: LineChoices | null;
  /** What the vendor rules give the line, whatever it holds; null when they can't be read. */
  rules: LineRules | null;
  /** Why `choices` or `rules` is null, each one sentence. */
  missing: string[];
  /** Stands for what the line, its Category and its Tag show. A save sends it back as it is. */
  seen: string;
}

export interface LineChoices {
  category: {
    /** What the cell holds; "" when it is empty. */
    holds: string;
    choices: string[];
    /** A sentence to show with it, such as why the cell can't be changed here. */
    says: string | null;
  };
  /** Null when the month's tab has no Tag column, or neither the program nor the line has tags. */
  tag: { holds: string[]; choices: string[]; says: string | null } | null;
}

export interface LineRules {
  /** "" when they give none. */
  category: string;
  tags: string[];
  /** How the line was matched. */
  says: string;
}

/** What setting a line's Category, its tags or both takes. One left out stays as it is; "" and [] clear the cell. */
export interface LineBody {
  /** The LineDetail's own. */
  seen: string;
  category?: string;
  /** All the line's tags. */
  tags?: string[];
}

export interface LineSaved {
  saved: true;
  /**
   * The Change to undo: the one that holds the save's cells, or of a save that only finishes an earlier one, that one's.
   * Left out when nothing was changed. Never shown.
   */
  change?: string;
  /** The cells are saved and something that goes with them isn't, in words. The same save again finishes it. */
  missed?: string;
  /** With `missed`: the problem that was kept, as Refused has it. None when a change made meanwhile is why. */
  problemId?: string;
}

/**
 * 409 with `line`: the line isn't as the screen showed it, and `line` is how it is now, null when it is gone, and left out
 * when it couldn't be read again. 409 without: a run is going. 422: Settings need fixing, or the value can't be set. 400:
 * the request isn't one. 502: something failed, and the sentence says whether part of it may be saved.
 */
export interface LineRefused {
  error: string;
  line?: LineDetail | null;
  /** When it failed: the problem that was kept, as Refused has it. */
  problemId?: string;
  /** Only when a run is going: a 409 with neither is a line that changed and couldn't be read again. */
  runGoing?: true;
}
