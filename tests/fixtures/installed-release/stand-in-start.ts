// Goes between main.ts and the real start.ts when tests/rehearsal-install.test.ts bundles main.ts: the launch main.ts
// gives, started for real, with every request to Google sent to the test's stand-in on loopback. Only first run's three
// calls to Google are made here, since main.ts makes them straight to Google; its sign-in saves a made-up token in
// place of the browser's. The app runs in a process of its own, which vitest's network guard doesn't cover, so the
// guard is loaded here too.

import "../../setup-network-guard";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { searchToolSpreadsheets } from "../../../src/app/server/setup";
import { type AppLaunch, startApp as realStart } from "../../../src/app/server/start";
import { getAuthClient } from "../../../src/shared/google/auth";
import { googleClients, type GoogleTarget } from "../../../src/shared/google/clients";

export async function startApp(launch: AppLaunch): Promise<string> {
  const google = JSON.parse(process.env.BOOKS_TEST_GOOGLE!) as Required<GoogleTarget>;
  const signedIn = () => getAuthClient(launch.signIn, { tokenUrl: google.tokenUrl });
  return realStart({
    ...launch,
    google,
    setup: {
      ...launch.setup!,
      ports: {
        checkSignIn: async () => void (await signedIn()),
        signIn: async (onUrl) => {
          onUrl("http://127.0.0.1/made-up-sign-in");
          mkdirSync(dirname(launch.signIn.googleToken), { recursive: true });
          writeFileSync(
            launch.signIn.googleToken,
            JSON.stringify({
              access_token: "stand-in",
              refresh_token: "stand-in-refresh",
              expiry_date: Date.now() + 3_600_000,
            }),
          );
        },
        findToolSpreadsheets: async () => searchToolSpreadsheets(googleClients(await signedIn(), google).drive.files),
      },
    },
  });
}
