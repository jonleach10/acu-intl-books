// What a screen may say of an error. Never its text, unless the app wrote that text for the screen (PlainError): the text
// of Google's client holds the address it asked for, with the spreadsheet's ID, and a parser's can quote a bank file.

import { PlainError } from "../../shared/plain-error";
import { codeOf } from "../../shared/problem-report/classify";
import { PROBLEM_WORDS } from "../../shared/problem-report/codes";
import { MAX_CAUSES } from "../../shared/problem-report/frames";

/** An error the app has no words for, in a run or an action that was given nothing. */
export const UNEXPECTED_ERROR = "Something went wrong that the app didn't expect.";

/** The same, after a start with parameters. */
export const UNTOLD_ERROR =
  "Something went wrong that the app can't show here, because it could quote what you gave it. Call support if it keeps happening.";

/** The app's own sentence, from the error or one it wraps, or null. */
export function ownWords(err: unknown): string | null {
  let at: unknown = err;
  for (let depth = 0; depth < MAX_CAUSES && typeof at === "object" && at !== null; depth++) {
    if (at instanceof PlainError) return at.message;
    at = (at as { cause?: unknown }).cause;
  }
  return null;
}

/** Whether it was more than the app's own refusal that stopped a read of Settings: `err` is absent when they need fixing. */
export const isFailure = (err: unknown): boolean => err !== undefined && ownWords(err) === null;

/** Whether Google's sign-in is gone, by the error or one it wraps: the app then says how to sign in, and not to try again. */
export const isSignedOut = (err: unknown): boolean => codeOf(err, "failed").code === "google-signed-out";

/**
 * The app's own sentence, or `says` with the kind of error in front of it, if the app can tell: trying again doesn't help
 * an app that has to be signed in first.
 */
export function toldWhy(err: unknown, says: string): string {
  return ownWords(err) ?? `${told(err, "")} ${says}`.trim();
}

/** The app's own sentence, or what kind of error it is in plain words, or `otherwise` when that says nothing. */
export function told(err: unknown, otherwise: string = UNEXPECTED_ERROR): string {
  const own = ownWords(err);
  if (own !== null) return own;
  const { code } = codeOf(err, "failed");
  return code === "step-failed" ? otherwise : PROBLEM_WORDS[code].stuck;
}
