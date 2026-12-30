// Claude's sign-in on this Mac. Re-exported by src/app/api.ts.

/** GET /api/claude/status, and POST /api/claude/check's 202: whether Claude may read here, and what to say about it. */
export interface ClaudeView {
  /**
   * `checking` from launch, or Check Again, until the check answers: read it again until it changes. `support-account` is
   * signed in with support's account, which counts as off.
   */
  state: "checking" | "signed-in" | "not-signed-in" | "not-answering" | "not-installed" | "support-account";
  /** The Settings line. Signed in, it names the account when the check prints it. */
  line: string;
  /** Whether Claude may read: signed in, with the admin's own account. */
  on: boolean;
}
