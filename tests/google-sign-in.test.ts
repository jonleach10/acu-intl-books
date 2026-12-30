// The sign-in itself (runInteractiveAuth, src/shared/google/auth.ts) from Google's page back to the token file, with a
// token endpoint of the test's own on loopback: a permission left out, a sign-in that breaks off or is canceled, and an
// older sign-in's client that refreshes afterwards. Nothing reaches Google. Made-up client, codes and tokens only.

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keptSignIn } from "../src/app/server/kept-sign-in";
import { getAuthClient, runInteractiveAuth, SCOPES } from "../src/shared/google/auth";
import type { TimeLimits } from "../src/shared/google/time-limits";

const OLD = { access_token: "made-up-old-access", refresh_token: "made-up-old-refresh" };

let dir: string;
let paths: { oauthClient: string; googleToken: string };
let google: Server;
let tokenUrl: string;
/** What the token endpoint answers next; null for nothing at all. */
let answer: { status: number; json: unknown } | null;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "books-sign-in-"));
  paths = { oauthClient: join(dir, "oauth-client.json"), googleToken: join(dir, "google-token.json") };
  writeFileSync(
    paths.oauthClient,
    JSON.stringify({ installed: { client_id: "made-up.apps.example", client_secret: "made-up-secret" } }),
  );
  google = createServer((req, res) => {
    req.resume();
    if (answer === null) return;
    res.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.json));
  });
  await new Promise<void>((resolve) => google.listen(0, "127.0.0.1", resolve));
  tokenUrl = `http://127.0.0.1:${(google.address() as AddressInfo).port}/token`;
  answer = { status: 200, json: token(SCOPES) };
});

afterEach(async () => {
  google.closeAllConnections();
  await new Promise((resolve) => google.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

const token = (scopes: readonly string[]) => ({
  access_token: "made-up-new-access",
  refresh_token: "made-up-new-refresh",
  expires_in: 3599,
  token_type: "Bearer",
  scope: scopes.join(" "),
});

const saved = () => JSON.parse(readFileSync(paths.googleToken, "utf8")) as Record<string, unknown>;

/** The admin goes through Google's page: gives the error the sign-in ended with, or null, and what the browser says. */
async function signIn(opts: { stillWanted?: () => boolean; limits?: TimeLimits } = {}) {
  const urls: string[] = [];
  const done = runInteractiveAuth(paths, { onUrl: (url) => urls.push(url), tokenUrl, ...opts }).then(
    () => null,
    (err: unknown) => err as Error,
  );
  await expect.poll(() => urls.length).toBe(1);
  const page = new URL(urls[0]!);
  const back = new URL(page.searchParams.get("redirect_uri")!);
  back.searchParams.set("code", "made-up-code");
  back.searchParams.set("state", page.searchParams.get("state")!);
  const res = await fetch(back);
  return { page, browser: { status: res.status, text: await res.text() }, err: await done };
}

describe("a complete sign-in", () => {
  it("replaces the old one, readable by this user only, and leaves no other file", async () => {
    writeFileSync(paths.googleToken, JSON.stringify(OLD));
    const { err, browser } = await signIn();

    expect(err).toBeNull();
    expect(browser).toEqual({ status: 200, text: "ACU Int'l Books is signed in. You can close this tab." });
    expect(saved()).toMatchObject({ refresh_token: "made-up-new-refresh" });
    expect(statSync(paths.googleToken).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir).sort()).toEqual(["google-token.json", "oauth-client.json"]);
  });

  it("lets the admin choose the account on Google's page, and asks for the same permissions as before", async () => {
    const { page } = await signIn();

    expect(page.searchParams.get("prompt")).toBe("select_account consent");
    expect(page.searchParams.get("scope")).toBe(
      "https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/gmail.modify",
    );
  });

  it("counts as complete when Google names no permissions, which is its way to say that all were given", async () => {
    answer = { status: 200, json: { ...token(SCOPES), scope: undefined } };
    expect((await signIn()).err).toBeNull();
  });
});

describe("a sign-in that isn't complete", () => {
  it.each(SCOPES)("without %s isn't used: the old one stays, and the browser says why", async (left) => {
    writeFileSync(paths.googleToken, JSON.stringify(OLD));
    answer = { status: 200, json: token(SCOPES.filter((s) => s !== left)) };
    const { err, browser } = await signIn();

    expect(err?.name).toBe("MissingPermissionError");
    expect(browser.status).toBe(400);
    expect(browser.text).toContain("Google didn't give the app everything it needs.");
    expect(saved()).toEqual(OLD);
  });

  it("saves nothing on a Mac with no sign-in yet", async () => {
    answer = { status: 200, json: token(SCOPES.slice(0, 2)) };
    await signIn();
    expect(existsSync(paths.googleToken)).toBe(false);
  });

  it("that Google breaks off leaves the old one, and doesn't tell the browser that it worked", async () => {
    writeFileSync(paths.googleToken, JSON.stringify(OLD));
    answer = { status: 400, json: { error: "invalid_grant" } };
    const { err, browser } = await signIn();

    expect(err).not.toBeNull();
    expect(browser.status).toBe(400);
    expect(browser.text).not.toMatch(/is signed in|made-up/);
    expect(saved()).toEqual(OLD);
  });

  it("that Google never answers ends, leaves the old one, and can be tried again", { timeout: 30_000 }, async () => {
    writeFileSync(paths.googleToken, JSON.stringify(OLD));
    answer = null;
    const { err, browser } = await signIn({ limits: { read: 500, write: 500, upload: 500, token: 500 } });

    expect(err).toMatchObject({ code: "ETIMEDOUT" });
    expect(browser).toEqual({
      status: 400,
      text: "Google's sign-in didn't finish. Try again.\nYou can close this tab.",
    });
    expect(saved()).toEqual(OLD);
    answer = { status: 200, json: token(SCOPES) };
    expect((await signIn()).err).toBeNull();
  });

  it("that was canceled in the app meanwhile leaves the old one", async () => {
    writeFileSync(paths.googleToken, JSON.stringify(OLD));
    const { err, browser } = await signIn({ stillWanted: () => false });

    expect(err).not.toBeNull();
    expect(browser.text).toContain("canceled");
    expect(saved()).toEqual(OLD);
  });
});

describe("the sign-in kept beside another account's (kept-sign-in.ts)", () => {
  const kept = () => keptSignIn(paths.googleToken, () => "demo-old-tool");

  it("comes back whole after a new sign-in, readable by this user only, and no copy is left", async () => {
    writeFileSync(paths.googleToken, JSON.stringify(OLD), { mode: 0o600 });
    kept().keepSignIn();
    await signIn();
    // Kept once: the account from before the first switch is the one to go back to.
    kept().keepSignIn();
    expect(saved()).toMatchObject({ refresh_token: "made-up-new-refresh" });

    expect(kept().restoreSignIn()).toBe(true);
    expect(saved()).toEqual(OLD);
    expect(statSync(paths.googleToken).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir).sort()).toEqual(["google-token.json", "oauth-client.json"]);
    expect(kept().restoreSignIn()).toBe(false);
  });

  it("is gone once it's forgotten, and a Mac with no sign-in keeps none", async () => {
    kept().keepSignIn();
    expect(kept().restoreSignIn()).toBe(false);
    writeFileSync(paths.googleToken, JSON.stringify(OLD));
    kept().keepSignIn();
    kept().forgetKeptSignIn();
    expect(kept().restoreSignIn()).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(["google-token.json", "oauth-client.json"]);
  });
});

describe("the app stops while another account's tool spreadsheet is being picked", () => {
  const files = () => readdirSync(dir).sort();

  it("after the pick was written: the new account stays with the new spreadsheet, and the old sign-in goes", async () => {
    let picked = "demo-old-tool";
    writeFileSync(paths.googleToken, JSON.stringify(OLD), { mode: 0o600 });
    keptSignIn(paths.googleToken, () => picked).keepSignIn();
    await signIn();
    picked = "demo-new-tool";

    // The next launch.
    expect(keptSignIn(paths.googleToken, () => picked).restoreSignIn()).toBe(false);
    expect(saved()).toMatchObject({ refresh_token: "made-up-new-refresh" });
    expect(files()).toEqual(["google-token.json", "oauth-client.json"]);
  });

  it("while the old sign-in was being kept: the next launch leaves no half copy of it", () => {
    writeFileSync(paths.googleToken, JSON.stringify(OLD), { mode: 0o600 });
    writeFileSync(`${paths.googleToken}.before.new`, JSON.stringify(OLD).slice(0, 20), { mode: 0o600 });

    expect(keptSignIn(paths.googleToken, () => "demo-old-tool").restoreSignIn()).toBe(false);
    expect(saved()).toEqual(OLD);
    expect(files()).toEqual(["google-token.json", "oauth-client.json"]);
  });

  it("the kept sign-in is readable by this user only", () => {
    writeFileSync(paths.googleToken, JSON.stringify(OLD), { mode: 0o600 });
    keptSignIn(paths.googleToken, () => "demo-old-tool").keepSignIn();
    expect(statSync(`${paths.googleToken}.before`).mode & 0o777).toBe(0o600);
  });
});

describe("an older sign-in's client, still in use after another account signed in", () => {
  it("doesn't put its own token back when it refreshes", async () => {
    writeFileSync(paths.googleToken, JSON.stringify({ ...OLD, expiry_date: Date.now() + 3_600_000 }));
    const old = await getAuthClient(paths, { tokenUrl });
    await signIn();

    answer = { status: 200, json: { access_token: "made-up-old-access-2", expires_in: 3599, token_type: "Bearer" } };
    old.setCredentials({ ...old.credentials, expiry_date: Date.now() - 60_000 });
    expect((await old.getAccessToken()).token).toBe("made-up-old-access-2");

    expect(saved()).toMatchObject({ access_token: "made-up-new-access", refresh_token: "made-up-new-refresh" });
  });
});
