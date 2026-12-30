// Runs before every screen test (the dom project in vitest.config.ts). Testing Library unmounts the screens by itself
// only where afterEach is a global, and this config sets no globals, so each test's screen is cleared here instead.

import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  cleanup();
  // What a page keeps for its next start (useReceipts.ts) is no other test's.
  localStorage.clear();
});
