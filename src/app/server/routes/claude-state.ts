// Claude's sign-in on this Mac: its state, and Check Again. Neither writes anything or takes the lock, and both answer
// at once, while Settings need fixing too. The state's address ends in `status` because no string in src/ may end in
// the program's own name (tests/claude-route.test.ts).

import type { ClaudeView } from "../../api";
import { CHECK_WHILE_RUNNING } from "../claude-state";
import type { RouteModule } from "../routes";
import { noOtherRun } from "../runs";

export const claudeStateRoutes: RouteModule = {
  name: "claude-state",
  mount(app, { opts, claude, lifetime, runDeps }) {
    app.get("/api/claude/status", (c) => c.json(claude.view() satisfies ClaudeView));

    // Never during a run. A click being saved doesn't matter: it doesn't use Claude, and this changes nothing it reads.
    app.post("/api/claude/check", noOtherRun(runDeps, opts.thisMac.host), (c) => {
      // A start on its way has no lock yet, or took it after the look above. Nothing waits between here and the check.
      if (lifetime.runGoing()) return c.json({ error: CHECK_WHILE_RUNNING }, 409);
      claude.check();
      return c.json(claude.view() satisfies ClaudeView, 202);
    });
  },
};
