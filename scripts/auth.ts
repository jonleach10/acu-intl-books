// npm run auth — sign in to Google once; the token is saved to .secrets/google-token.json.

import { AuthError, getAuthClient, runInteractiveAuth } from "../src/shared/google/auth";
import { googleClients } from "../src/shared/google/clients";

try {
  await runInteractiveAuth();
  const auth = await getAuthClient();
  const { data } = await googleClients(auth).drive.about.get({ fields: "user(emailAddress)" });
  console.log(`Authorised as ${data.user?.emailAddress ?? "unknown user"}.`);
} catch (err) {
  console.error(err instanceof AuthError ? err.message : err);
  process.exitCode = 1;
}
