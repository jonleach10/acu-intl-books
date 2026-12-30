// Stands in for src/app/server/start.ts when tests/installed-release.test.ts bundles main.ts: it prints the launch the
// installed app's real entry point gives, and starts nothing.

import type { AppLaunch } from "../../../src/app/server/start";

export async function startApp(launch: AppLaunch): Promise<string> {
  console.log(`LAUNCH ${JSON.stringify(launch)}`);
  return "nothing was started";
}
