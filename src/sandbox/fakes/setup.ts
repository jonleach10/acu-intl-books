// In-memory fake of first run's ports and the data folder: SetupPorts and SetupData with no Google and no
// browser. A test or the sandbox says what the data folder holds at launch, how Google answers the token and the Drive
// search, and when the admin finishes signing in: `finishSignIn` or `failSignIn`, or by itself after `finishAfterMs`.
// Made-up values only: the token is a stand-in, never a real one.

import {
  type FoundSpreadsheet,
  parsePickedFile,
  pickedFileText,
  type SetupData,
  type SetupPorts,
} from "../../app/server/setup";
import { AuthError, MissingPermissionError } from "../../shared/google-errors";

/** The data folder's file names, as paths.ts names them. */
const TOKEN_FILE = "google-token.json";
const PICKED_FILE = "tool-spreadsheet.json";
const KEPT_FILE = "google-token.json.before";

/** What a fake sign-in saves: the shape of a stored Google token, with made-up values. */
export const FAKE_TOKEN_TEXT = JSON.stringify({
  access_token: "sandbox-access-token",
  refresh_token: "sandbox-refresh-token",
  scope: "made-up",
  token_type: "Bearer",
});

export interface FakeSetupOptions {
  /** A Google token is saved on this Mac at launch. */
  token?: boolean;
  /** The tool spreadsheet picked on this Mac at launch. */
  picked?: string;
  /** What the Drive search finds. */
  found?: FoundSpreadsheet[];
  /** The admin finishes signing in this long after the sign-in page opens, with no call to `finishSignIn`. */
  finishAfterMs?: number;
  /** FakeSetup's `next`. */
  next?: FakeSignIn[];
}

/** One time through Google's page. */
export interface FakeSignIn {
  /** The account chosen, and what its Drive search finds. The same as before when absent. */
  as?: { account: string; found: FoundSpreadsheet[] };
  /** A box was left empty. */
  permissionMissing?: true;
}

export class FakeSetup implements SetupPorts, SetupData {
  /** data/: the files first run reads and writes, by name. */
  readonly files = new Map<string, string>();
  /** How Google answers the saved token: takes it, refuses it (revoked), or can't be reached. */
  google: "up" | "refused" | "down" = "up";
  /** Whether the Drive search answers. */
  drive: "up" | "down" = "up";
  found: FoundSpreadsheet[];
  /** Who the saved token is for, as `whoAmI` names them: for the ports beside this fake. */
  account = "Demo admin (admin@example.org)";
  /** How the admin's next sign-ins go, in turn; after the last, a whole one by the same account. */
  readonly next: FakeSignIn[];
  /** The sign-in page's made-up address. */
  readonly signInUrl = "https://accounts.google.com/o/oauth2/v2/auth?client_id=sandbox-demo-client";
  signIns = 0;
  /** The account of the sign-in kept beside the token, and what its Drive search finds. */
  private kept: (Pick<FakeSetup, "account" | "found"> & { picked: string | null }) | null = null;
  private waiting: { finish: () => void; fail: (err: Error) => void } | null = null;

  constructor(private readonly opts: FakeSetupOptions = {}) {
    if (opts.token) this.files.set(TOKEN_FILE, FAKE_TOKEN_TEXT);
    if (opts.picked !== undefined) this.files.set(PICKED_FILE, pickedFileText(opts.picked));
    this.found = opts.found ?? [];
    this.next = opts.next ?? [];
  }

  keepSignIn(): void {
    const token = this.files.get(TOKEN_FILE);
    if (token === undefined || this.kept !== null) return;
    this.kept = { account: this.account, found: this.found, picked: this.readPicked() };
    this.files.set(KEPT_FILE, token);
  }

  hasKeptSignIn(): boolean {
    return this.files.has(KEPT_FILE);
  }

  restoreSignIn(): boolean {
    const { kept } = this;
    const token = this.files.get(KEPT_FILE);
    this.forgetKeptSignIn();
    if (kept === null || token === undefined || kept.picked !== this.readPicked()) return false;
    this.files.set(TOKEN_FILE, token);
    this.account = kept.account;
    this.found = kept.found;
    return true;
  }

  forgetKeptSignIn(): void {
    this.files.delete(KEPT_FILE);
    this.kept = null;
  }

  hasToken(): boolean {
    return this.files.has(TOKEN_FILE);
  }

  readPicked(): string | null {
    return parsePickedFile(this.files.get(PICKED_FILE) ?? null);
  }

  writePicked(id: string): void {
    this.files.set(PICKED_FILE, pickedFileText(id));
  }

  async checkSignIn(): Promise<void> {
    if (this.google === "down")
      throw Object.assign(new Error("getaddrinfo ENOTFOUND oauth2.googleapis.com"), { code: "ENOTFOUND" });
    if (!this.hasToken()) throw new AuthError("No Google token yet.");
    if (this.google === "refused") throw new AuthError("Google token was revoked or has expired (invalid_grant).");
  }

  signIn(onUrl: (url: string) => void, stillWanted: () => boolean): Promise<void> {
    this.signIns++;
    onUrl(this.signInUrl);
    return new Promise<void>((resolve, reject) => {
      this.waiting = {
        finish: () => {
          const { as, permissionMissing } = this.next.shift() ?? {};
          if (permissionMissing) return reject(new MissingPermissionError());
          if (!stillWanted()) return reject(new AuthError("This sign-in was canceled in the app."));
          this.files.set(TOKEN_FILE, FAKE_TOKEN_TEXT);
          if (as !== undefined) {
            this.files.set(TOKEN_FILE, FAKE_TOKEN_TEXT.replace("made-up", `made-up for ${as.account}`));
            Object.assign(this, as);
          }
          this.google = "up";
          resolve();
        },
        fail: reject,
      };
      if (this.opts.finishAfterMs !== undefined) setTimeout(() => this.finishSignIn(), this.opts.finishAfterMs);
    });
  }

  /** The admin signed in on Google's page: the token is saved. */
  finishSignIn(): void {
    const waiting = this.waiting;
    this.waiting = null;
    waiting?.finish();
  }

  /** The sign-in didn't finish: Google's page said no, or it timed out. */
  failSignIn(message: string): void {
    const waiting = this.waiting;
    this.waiting = null;
    waiting?.fail(new AuthError(message));
  }

  async findToolSpreadsheets(): Promise<FoundSpreadsheet[]> {
    if (this.drive === "down") throw new Error("The service is currently unavailable.");
    return this.found;
  }
}
