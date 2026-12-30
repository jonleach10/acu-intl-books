// The Amazon sign-in: the banner and Sign In to Amazon, and Start for a run that uses Amazon while signed out.

import type { Scene } from "../scenes";
import { MAC, MONTHS_READ, open, press, see, shot } from "./steps";

const AMAZON_BANNER = "Amazon is signed out, so Amazon rows can't get their invoices.";
const SIGNING_IN = "Sign in to Amazon in the window that opened";

export const AMAZON_SCENES: Scene[] = [
  {
    // The banner, then Sign In to Amazon. The fake window waits for the admin, so the note stays.
    name: "amazon-signed-out",
    setup: "amazon-signed-out",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      see(AMAZON_BANNER),
      shot("amazon-signed-out"),
      press("Sign In to Amazon"),
      see(SIGNING_IN),
      shot("amazon-signing-in"),
    ],
  },
  {
    // Start for a run that uses Amazon, signed out: the dialog, then Sign In Now's note.
    name: "amazon-run",
    setup: "amazon-run",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      see(AMAZON_BANNER),
      press("Start"),
      // The dialog's body: its title matches the banner too, since text is found ignoring case.
      see("gets the invoices for Amazon rows."),
      shot("amazon-dialog"),
      press("Sign In Now"),
      see("starts once you're signed in."),
      shot("amazon-signing-in-then"),
    ],
  },
];
