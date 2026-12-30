// What Google's real client throws when nothing answers, on a closed loopback port, beside the fake that stands in for it
// in the scenes and the tests: both hold the spreadsheet's ID in their text, and both are told as a lost connection.
// Made-up IDs only.

import { OAuth2Client } from "google-auth-library";
import { expect, it } from "vitest";
import { told } from "../src/app/server/told";
import { googleDown } from "../src/sandbox/fakes/google-down";
import { googleClients } from "../src/shared/google/clients";
import { Sheets } from "../src/shared/google/sheets";
import { codeOf, errorForLog } from "../src/shared/problem-report/classify";

const ID = "DEMO-SHEET-ID-DEMO-SHEET-ID";

async function realError(): Promise<Error> {
  const auth = new OAuth2Client();
  auth.setCredentials({ access_token: "made-up", expiry_date: Date.now() + 3_600_000 });
  const { sheets } = googleClients(auth, { rootUrl: "http://127.0.0.1:9/" });
  return new Sheets(auth, ID, sheets).readCells("(2) February 2026").then(
    () => Promise.reject(new Error("Port 9 answered")),
    (err: unknown) => err as Error,
  );
}

it("the real client's error and the fake's hold the ID, are as long, and are the same to the app", async () => {
  const real = await realError();
  const fake = googleDown(ID, "ECONNREFUSED");
  for (const err of [real, fake]) {
    expect(err.message).toMatch(new RegExp(`^request to http.*/v4/spreadsheets/${ID}\\?.*fields=.* failed, reason: `));
    expect(err.message.length).toBeGreaterThan(250);
    expect(codeOf(err, "failed").code).toBe("google-unreachable");
    expect(told(err)).toBe("The app couldn't reach Google.");
    expect(errorForLog(err, process.cwd())).toMatch(/^google-unreachable Error ECONNREFUSED at src\/[\w/.-]+\.ts:\d+/);
  }
  // Without its code the real one is still a request that got no answer.
  const bare = Object.assign(real, { code: undefined, cause: undefined });
  expect(codeOf(bare, "failed").code).toBe("google-unreachable");
}, 30_000);
