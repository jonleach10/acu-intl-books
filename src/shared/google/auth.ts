// OAuth as the user, desktop loopback flow with PKCE. The client JSON comes from the
// Cloud project's "Desktop app" client (docs/google-setup.md); the token is stored next to it.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { CodeChallengeMethod, OAuth2Client, type Credentials } from "google-auth-library";
import { APP_NAME } from "../app-name";
import { PATHS } from "../config";
import { AuthError, MissingPermissionError } from "../google-errors";
import { googleClients, type GoogleTarget } from "./clients";
import { TIME_LIMITS, timeLimit } from "./time-limits";

// AuthError lives in ../google-errors, so a run function can catch it without google-auth-library.
export { AuthError };

export const SCOPES = [
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/gmail.modify",
];

const LOGIN_TIMEOUT_MS = 5 * 60_000;

interface ClientSecrets {
  clientId: string;
  clientSecret: string;
}

interface Paths {
  oauthClient: string;
  googleToken: string;
}

/** A test's own token endpoint, for a refresh and for the sign-in's code, and its time limits. Google's when absent. */
type TokenEndpoint = Pick<GoogleTarget, "tokenUrl" | "limits">;

/**
 * What a sign-in's client needs for its own requests. googleClients gives its three clients their own time limits, which
 * win over this one.
 */
function tokenRequests({ tokenUrl, limits = TIME_LIMITS }: TokenEndpoint) {
  return {
    transporterOptions: { adapter: timeLimit({ read: limits.token, write: limits.token, upload: limits.token }) },
    ...(tokenUrl === undefined ? {} : { endpoints: { oauth2TokenUrl: tokenUrl } }),
  };
}

/**
 * Returns an authorised client from the stored token. Never prompts; throws AuthError with the fix. A refresh goes to
 * Google's token endpoint, or to `tokenUrl` when a test gives one (the Google stand-in's): only callers' code sets it.
 */
export async function getAuthClient(paths: Paths = PATHS, opts: TokenEndpoint = {}): Promise<OAuth2Client> {
  const secrets = loadClientSecrets(paths.oauthClient);
  if (!existsSync(paths.googleToken)) {
    throw new AuthError("No Google token yet. Run `npm run auth`.");
  }
  const stored = JSON.parse(readFileSync(paths.googleToken, "utf8")) as Credentials;
  if (!stored.refresh_token) {
    throw new AuthError("Stored Google token has no refresh token. Run `npm run auth` again.");
  }

  const client = new StoredSignIn({
    clientId: secrets.clientId,
    clientSecret: secrets.clientSecret,
    ...tokenRequests(opts),
  });
  client.setCredentials(stored);
  persistRefreshes(client, paths.googleToken, stored);
  await client.getAccessToken();
  return client;
}

type RequestOptions = Parameters<OAuth2Client["request"]>[0];

/**
 * The client of a stored sign-in. Google can withdraw one at any time, as after a changed password, also while the app is
 * open. Every request says so with an AuthError, whichever way Google does: a refresh refused with a plain 400 and
 * `invalid_grant`, or within the hour an access token lasts, the call itself refused with a 401. A token can also run out
 * before this Mac's clock says so, as after the clock is set back, so a 401 first asks for a new one, once.
 */
class StoredSignIn extends OAuth2Client {
  protected override async refreshTokenNoCache(refreshToken?: string | null) {
    try {
      return await super.refreshTokenNoCache(refreshToken);
    } catch (err) {
      throw isInvalidGrant(err) ? withdrawn("invalid_grant", err) : err;
    }
  }

  protected override async requestAsync<T>(opts: RequestOptions, reAuthRetried = false) {
    try {
      return await super.requestAsync<T>(opts, reAuthRetried);
    } catch (err) {
      if (!isUnauthorized(err)) throw err;
      // Refused with invalid_grant when Google has withdrawn the sign-in.
      await this.refreshAccessToken();
      // A file's stream is used up, so it can't be sent again: the call fails as it did, and the next one goes through.
      if (opts.data instanceof Readable) throw err;
      try {
        return await super.requestAsync<T>(opts, true);
      } catch (again) {
        throw isUnauthorized(again) ? withdrawn("401", again) : again;
      }
    }
  }
}

function isUnauthorized(err: unknown): boolean {
  return (err as { response?: { status?: unknown } } | null)?.response?.status === 401;
}

function withdrawn(how: string, cause: unknown): AuthError {
  return new AuthError(`Google token was revoked or has expired (${how}). Run \`npm run auth\` to sign in again.`, {
    cause,
  });
}

/** How long a launch waits for Google's word on the stored sign-in. */
const ASK_MS = 5_000;

/**
 * Whether Google takes the stored sign-in, for a launch: throws AuthError when it doesn't. A stored access token counts as
 * good until its hour is over, also when Google has withdrawn it, so Google is asked. Any other answer, or none, is for
 * the screens to meet.
 */
export async function checkSignIn(paths: Paths, target?: GoogleTarget): Promise<void> {
  const { drive } = googleClients(await getAuthClient(paths, target), target);
  try {
    await drive.about.get({ fields: "user" }, { signal: AbortSignal.timeout(ASK_MS), retry: false });
  } catch (err) {
    if (err instanceof AuthError) throw err;
  }
}

/**
 * How the sign-in link reaches the person signing in: by default (`npm run auth`) it is printed, and the browser opened
 * on it. The installed app gives its own, so first run's screen can offer the link too.
 */
export interface InteractiveAuthOptions extends TokenEndpoint {
  onUrl?: (url: string) => void;
  /** Asked just before the token is saved. False when the person canceled in the app meanwhile: nothing is saved. */
  stillWanted?: () => boolean;
}

function printAndOpen(url: string): void {
  console.log(`Opening the browser to sign in. If it does not open, visit:\n\n${url}\n`);
  execFile("open", [url], () => {}); // macOS; failure is fine, the URL is printed
}

/** Interactive sign-in: shows the link (`onUrl`), waits for the loopback redirect, saves the token. */
export async function runInteractiveAuth(paths: Paths = PATHS, opts: InteractiveAuthOptions = {}): Promise<void> {
  const secrets = loadClientSecrets(paths.oauthClient);
  const state = randomBytes(16).toString("hex");

  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const client = new OAuth2Client({
      ...secrets,
      redirectUri,
      ...tokenRequests(opts),
    });
    const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
    const authUrl = client.generateAuthUrl({
      access_type: "offline",
      // `consent` always returns a refresh token. `select_account` shows the accounts, also when the browser has only one.
      prompt: "select_account consent",
      scope: SCOPES,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: CodeChallengeMethod.S256,
    });

    const code = waitForCode(server, state);
    (opts.onUrl ?? printAndOpen)(authUrl);

    const back = await code;
    try {
      const { tokens } = await client.getToken({ code: back.code, codeVerifier, redirect_uri: redirectUri });
      if (!tokens.refresh_token) {
        throw new AuthError(
          "Google did not return a refresh token. Remove the app's access in your Google account and retry.",
        );
      }
      if (lacksPermission(tokens)) throw new MissingPermissionError();
      if (opts.stillWanted?.() === false) throw new AuthError("This sign-in was canceled in the app.");
      saveToken(paths.googleToken, tokens);
    } catch (err) {
      // Only the app's own words: Google's error can quote the request, which holds the code.
      say(back.res, 400, err instanceof AuthError ? err.message : "Google's sign-in didn't finish. Try again.");
      throw err;
    }
    say(back.res, 200, `${APP_NAME} is signed in.`);
    console.log(`Signed in. Token saved to ${paths.googleToken}`);
  } finally {
    server.close();
  }
}

/** Whether a box was left empty on Google's page. A token that names no scopes has all that were asked for (RFC 6749, 5.1). */
function lacksPermission({ scope }: Credentials): boolean {
  const given = scope?.split(" ");
  return given !== undefined && !SCOPES.every((s) => given.includes(s));
}

/** What the browser says once the person is back from Google's page. */
function say(res: ServerResponse, status: number, message: string): void {
  const end = status === 200 ? " " : "\n";
  res.writeHead(status, { "Content-Type": "text/plain" }).end(`${message}${end}You can close this tab.`);
}

/** The code Google sends the browser back with. The browser waits for its answer until the sign-in is complete. */
function waitForCode(
  server: ReturnType<typeof createServer>,
  expectedState: string,
): Promise<{ code: string; res: ServerResponse }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new AuthError("Timed out waiting for the Google sign-in.")),
      LOGIN_TIMEOUT_MS,
    );

    let used = false;
    server.on("request", (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/") {
        res.writeHead(404).end();
        return;
      }
      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");

      const fail = (message: string) => {
        say(res, 400, message);
        clearTimeout(timer);
        reject(new AuthError(message));
      };

      if (error) return fail(`Google sign-in failed: ${error}`);
      if (state !== expectedState) return fail("Sign-in response had the wrong state value; try again.");
      if (!code) return fail("Sign-in response had no code.");
      if (used) return say(res, 400, "This sign-in was used already.");

      used = true;
      clearTimeout(timer);
      resolve({ code, res });
    });
  });
}

function loadClientSecrets(path: string): ClientSecrets {
  if (!existsSync(path)) {
    throw new AuthError(`Missing ${path}. Download the Desktop OAuth client JSON (docs/google-setup.md, step 7).`);
  }
  const raw = JSON.parse(readFileSync(path, "utf8")) as {
    installed?: { client_id?: string; client_secret?: string };
  };
  const installed = raw.installed;
  if (!installed?.client_id || !installed.client_secret) {
    throw new AuthError(`${path} is not a Desktop app client (expected an "installed" section).`);
  }
  return { clientId: installed.client_id, clientSecret: installed.client_secret };
}

/**
 * Google only sends the refresh token once, so merge refreshed access tokens into what is stored. Once another sign-in is
 * in the file, this client's refreshes aren't saved any more: they would put the old account back.
 */
function persistRefreshes(client: OAuth2Client, path: string, stored: Credentials): void {
  let current = stored;
  client.on("tokens", (tokens) => {
    const replaced = existsSync(path) && storedRefreshToken(path) !== current.refresh_token;
    current = { ...current, ...tokens, refresh_token: tokens.refresh_token ?? current.refresh_token };
    if (!replaced) saveToken(path, current);
  });
}

function storedRefreshToken(path: string): string | null | undefined {
  return (JSON.parse(readFileSync(path, "utf8")) as Credentials).refresh_token;
}

/**
 * Written beside the old file and then moved over it, so a stop at any point leaves one whole sign-in. A link stays a
 * link: the file it leads to is replaced.
 */
function saveToken(path: string, tokens: Credentials): void {
  mkdirSync(dirname(path), { recursive: true });
  const file = existsSync(path) ? realpathSync(path) : path;
  const whole = `${file}.new`;
  writeFileSync(whole, JSON.stringify(tokens, null, 2), { mode: 0o600 });
  renameSync(whole, file);
}

function isInvalidGrant(err: unknown): boolean {
  const e = err as { message?: string; response?: { data?: { error?: string } } };
  return e?.response?.data?.error === "invalid_grant" || /invalid_grant/.test(e?.message ?? "");
}
