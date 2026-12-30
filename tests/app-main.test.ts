// The installed app's entry point hands first run the real check of the stored sign-in, on the release's own files, so that
// Quit and reopen leads to a sign-in once Google withdrew it (#718). The start itself is replaced: nothing listens, and
// nothing asks Google.

import { afterEach, expect, it, vi } from "vitest";
import type { startApp } from "../src/app/server/start";

const started = vi.hoisted(() => vi.fn<typeof startApp>(async () => "http://127.0.0.1:4310/"));
const checkSignIn = vi.hoisted(() => vi.fn());
vi.mock("../src/app/server/start", () => ({ startApp: started }));
vi.mock("../src/shared/google/auth", () => ({ checkSignIn, getAuthClient: vi.fn(), runInteractiveAuth: vi.fn() }));
// The release it would be built into has the screens and the OAuth client.
vi.mock("../src/app/server/paths", async (original) => {
  const paths = await original<typeof import("../src/app/server/paths")>();
  const installedLaunch: typeof paths.installedLaunch = (opts) =>
    paths.installedLaunch({ ...opts, exists: () => true });
  return { ...paths, installedLaunch };
});

const { argv } = process;
afterEach(() => {
  process.argv = argv;
  vi.restoreAllMocks();
});

it("the installed app checks the stored sign-in at a launch", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  process.argv = ["node", "server/index.js", "--home", "/demo/home"];
  await import("../src/app/server/main");
  const [options] = started.mock.calls[0]!;
  await options.setup!.ports.checkSignIn();
  expect(checkSignIn).toHaveBeenCalledExactlyOnceWith(options.signIn);
});
