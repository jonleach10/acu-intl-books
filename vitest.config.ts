import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

// Two projects: every .test.ts runs on Node, as before; a .test.tsx is a component test of a screen and runs in jsdom
// with Testing Library (#54 PR 0b). tests/setup-dom.ts clears each screen test's screen after it.
//
// tests/setup-network-guard.ts loads first in both: it refuses a test's TCP connection to anything but loopback, so a
// call to Google fails as a test (door 12), and clears the proxy variables, so no request goes round it through a proxy
// on loopback; with Node's environment proxy on (NODE_USE_ENV_PROXY) it refuses to load. It doesn't cover UDP, direct DNS
// queries, child processes or worker threads.
const NETWORK_GUARD = "tests/setup-network-guard.ts";

/**
 * How many test files run at once, unless the command says (--maxWorkers). Vitest's own answer is one fewer than the
 * cores. This never goes over that, and never over four. CI asks for all of its own.
 */
const WORKERS = Math.max(1, Math.min(4, availableParallelism() - 1));

export default defineConfig({
  test: {
    maxWorkers: WORKERS,
    projects: [
      {
        extends: true,
        test: { name: "node", include: ["tests/**/*.test.ts"], environment: "node", setupFiles: [NETWORK_GUARD] },
      },
      {
        extends: true,
        test: {
          name: "dom",
          include: ["tests/**/*.test.tsx"],
          environment: "jsdom",
          setupFiles: [NETWORK_GUARD, "tests/setup-dom.ts"],
        },
      },
    ],
  },
});
