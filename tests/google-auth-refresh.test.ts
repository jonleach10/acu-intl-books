// getAuthClient's refresh (src/shared/google/auth.ts) against the Google stand-in's token endpoint: an expired token is
// refreshed there, the next call carries the new token, and the token file keeps it. With no token URL the refresh
// goes to Google, which the network guard refuses here. Made-up client and tokens in a temp folder.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { told } from "../src/app/server/told";
import { AuthError, checkSignIn, getAuthClient } from "../src/shared/google/auth";
import { googleClients } from "../src/shared/google/clients";
import { SharedDrive } from "../src/shared/google/drive";
import { refusedByGoogle } from "../src/shared/google-errors";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { startGoogleStandIn, type GoogleStandIn } from "./google-stand-in";

let standIn: GoogleStandIn;
beforeEach(async () => {
  standIn = await startGoogleStandIn({ driveName: "Demo drive" });
});
afterEach(() => standIn.stop());

/** A made-up OAuth client and a token whose access token expired a minute ago. */
function expiredSignIn(): { oauthClient: string; googleToken: string } {
  const dir = mkdtempSync(join(tmpdir(), "auth-refresh-"));
  const oauthClient = join(dir, "oauth-client.json");
  const googleToken = join(dir, "google-token.json");
  writeFileSync(oauthClient, JSON.stringify({ installed: { client_id: "stand-in", client_secret: "stand-in" } }));
  writeFileSync(
    googleToken,
    JSON.stringify({ access_token: "expired", refresh_token: "stand-in-refresh", expiry_date: Date.now() - 60_000 }),
  );
  return { oauthClient, googleToken };
}

describe("getAuthClient with the stand-in's token URL", () => {
  it("refreshes an expired token at the stand-in, and the next call carries the new token", async () => {
    const paths = expiredSignIn();
    const auth = await getAuthClient(paths, { tokenUrl: standIn.target.tokenUrl });

    expect(standIn.tokensIssued).toEqual(["stand-in-access-1"]);
    await SharedDrive.open(auth, "Demo drive", standIn.target);
    expect(standIn.requests.at(-1)).toMatchObject({ path: "/drive/v3/drives", token: "stand-in-access-1" });
    // Google sends the refresh token once, so the stored one is kept beside the new access token.
    expect(JSON.parse(readFileSync(paths.googleToken, "utf8"))).toMatchObject({
      access_token: "stand-in-access-1",
      refresh_token: "stand-in-refresh",
    });
  });

  it("turns a revoked token into an AuthError that says to sign in again", async () => {
    standIn.refuseRefresh = true;
    const failed = getAuthClient(expiredSignIn(), { tokenUrl: standIn.target.tokenUrl });
    await expect(failed).rejects.toBeInstanceOf(AuthError);
    await expect(failed).rejects.toThrow("Run `npm run auth` to sign in again");
  });
});

describe("a sign-in that Google withdraws while the app is open", () => {
  /** Signed in, and Google takes it: a read goes through. */
  async function signedIn() {
    const paths = expiredSignIn();
    const auth = await getAuthClient(paths, standIn.target);
    const read = () => SharedDrive.open(auth, "Demo drive", standIn.target);
    await read();
    return { paths, auth, read };
  }
  /** What the next read fails with, as every part of the app takes it. */
  async function failsSignedOut(read: () => Promise<unknown>) {
    const err: unknown = await read().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AuthError);
    expect(told(err)).toBe(PROBLEM_WORDS["google-signed-out"].stuck);
    // Google refused before it did anything, so a write that fails so isn't in.
    expect(refusedByGoogle(err)).toBe(true);
  }

  it("is told as signed out when the hour is over and the refresh comes back as a 400 with invalid_grant", async () => {
    const { auth, read } = await signedIn();
    auth.setCredentials({ ...auth.credentials, expiry_date: Date.now() - 1_000 });
    standIn.refuseRefresh = true;
    await failsSignedOut(read);
  });

  it("is told as signed out within the hour too, when the call itself comes back as a 401", async () => {
    const { read } = await signedIn();
    standIn.refuseAccess = true;
    await failsSignedOut(read);
  });

  it("is told as signed out when Google has withdrawn both tokens, as after a changed password", async () => {
    const { read } = await signedIn();
    standIn.refuseAccess = true;
    standIn.refuseRefresh = true;
    await failsSignedOut(read);
  });

  it("isn't taken for one when only the access token ran out, as after the Mac's clock is set back", async () => {
    const { paths, auth, read } = await signedIn();
    standIn.staleToken = auth.credentials.access_token!;
    await read();
    // A new one was asked for once, and is kept.
    expect(standIn.tokensIssued).toEqual(["stand-in-access-1", "stand-in-access-2"]);
    expect(JSON.parse(readFileSync(paths.googleToken, "utf8"))).toMatchObject({ access_token: "stand-in-access-2" });
  });

  it("sends a write refused so again with all of it, and it lands once", async () => {
    const { auth } = await signedIn();
    const parent = standIn.drive.addPath(["Demo folder"]);
    standIn.staleToken = auth.credentials.access_token!;
    await googleClients(auth, standIn.target).drive.files.create({
      supportsAllDrives: true,
      requestBody: { name: "Made once", mimeType: "application/vnd.google-apps.folder", parents: [parent] },
    });
    expect(standIn.drive.folders.filter((f) => f.name === "Made once")).toMatchObject([{ parentId: parent }]);
    expect(standIn.requests.filter((r) => r.method === "POST" && r.path === "/drive/v3/files")).toHaveLength(2);
  });

  it("doesn't send a file's stream a second time: that one upload fails, and the next call goes through", async () => {
    const { auth, read } = await signedIn();
    const folderId = standIn.drive.addPath(["Demo folder"]);
    const drive = await SharedDrive.open(auth, "Demo drive", standIn.target);
    standIn.staleToken = auth.credentials.access_token!;
    const upload = { folderId, name: "demo.txt", mimeType: "text/plain", bytes: Buffer.from("demo") };
    const err: unknown = await drive.upload(upload).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 401 });
    expect(err).not.toBeInstanceOf(AuthError);
    expect(standIn.requests.filter((r) => r.method === "POST" && r.path.startsWith("/upload/"))).toHaveLength(1);
    await read();
  });

  it("is found at the next launch, though the stored token still has time left", async () => {
    const { paths } = await signedIn();
    await checkSignIn(paths, standIn.target);
    const stored = readFileSync(paths.googleToken, "utf8");
    standIn.refuseAccess = true;
    standIn.refuseRefresh = true;
    await expect(checkSignIn(paths, standIn.target)).rejects.toBeInstanceOf(AuthError);
    // Nothing but a new sign-in changes the stored one.
    expect(readFileSync(paths.googleToken, "utf8")).toBe(stored);
  });

  it("isn't taken for one when Google is only busy: the launch goes on, and the screens say it", async () => {
    const { paths, read } = await signedIn();
    standIn.failNext(429);
    await checkSignIn(paths, standIn.target);
    await read();
  });

  it("waits at most 5 seconds at a launch for Google's word, so an app that gets no answer still opens", async () => {
    const { paths } = await signedIn();
    // The limit is checked by what is asked for, and cut short so that the test doesn't wait it out.
    const real = AbortSignal.timeout.bind(AbortSignal);
    const limit = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => real(ms === 5_000 ? 50 : ms));
    standIn.hang((r) => r.path === "/drive/v3/about");
    await checkSignIn(paths, standIn.target);
    expect(limit).toHaveBeenCalledWith(5_000);
    expect(standIn.requests.at(-1)).toMatchObject({ path: "/drive/v3/about" });
    limit.mockRestore();
  });
});

describe("getAuthClient with no token URL", () => {
  it("refreshes at Google as before: here the network guard refuses it, naming Google's token host", async () => {
    await expect(getAuthClient(expiredSignIn())).rejects.toThrow("refused a connection to oauth2.googleapis.com");
    expect(standIn.requests).toEqual([]);
  });
});
