// The launch: a fresh token each time, and a link to, and a listener on, the loopback address only.

import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { installedLaunch } from "../src/app/server/paths";
import { launchLink, listenOnLoopback, LOOPBACK, makeLaunchToken } from "../src/app/server/serve";
import { realPorts } from "../src/shared/real-ports";
import { TEST_PROGRAM } from "./helpers/program";

const HOME = "/Users/someone/Library/Application Support/ACU Intl Books";
const RELEASE = `${HOME}/releases/0.3.0`;

/** A made-up Mac: the files that exist. */
function mac(...files: string[]): (path: string) => boolean {
  const present = new Set(files);
  return (path) => present.has(path);
}

const SCREENS = `${RELEASE}/screens/index.html`;
const CLIENT = `${RELEASE}/oauth-client.json`;
const TOKEN = `${HOME}/data/google-token.json`;
const PICKED = `${HOME}/data/tool-spreadsheet.json`;

describe("the installed app's launch (main.ts)", () => {
  it("finds the screens and the OAuth client in the release, and the token, the Amazon profile and the pick in data/", () => {
    expect(installedLaunch({ home: HOME, release: RELEASE, exists: mac(SCREENS, CLIENT, TOKEN, PICKED) })).toEqual({
      ok: true,
      screens: `${RELEASE}/screens`,
      signIn: { oauthClient: CLIENT, googleToken: TOKEN },
      appAmazonProfile: `${HOME}/data/amazon`,
      workFolder: `${HOME}/data/cache`,
      problemReports: `${HOME}/logs/problem-reports`,
      signature: `${HOME}/data/signature.png`,
      codeRoot: RELEASE,
      toolSpreadsheet: PICKED,
    });
  });

  it("refuses when the release has no screens", () => {
    expect(installedLaunch({ home: HOME, release: RELEASE, exists: mac(CLIENT, TOKEN, PICKED) })).toEqual({
      ok: false,
      problem: expect.stringMatching(/screens/),
    });
  });

  it("refuses when the release has no OAuth client, as a dry run's archive hasn't", () => {
    expect(installedLaunch({ home: HOME, release: RELEASE, exists: mac(SCREENS, TOKEN, PICKED) })).toEqual({
      ok: false,
      problem: expect.stringMatching(/OAuth client/),
    });
  });

  it("starts with no Google token or no pick in data/ yet: first run asks for them (78d)", () => {
    for (const exists of [mac(SCREENS, CLIENT, PICKED), mac(SCREENS, CLIENT, TOKEN), mac(SCREENS, CLIENT)])
      expect(installedLaunch({ home: HOME, release: RELEASE, exists })).toEqual({
        ok: true,
        screens: `${RELEASE}/screens`,
        signIn: { oauthClient: CLIENT, googleToken: TOKEN },
        appAmazonProfile: `${HOME}/data/amazon`,
        workFolder: `${HOME}/data/cache`,
        problemReports: `${HOME}/logs/problem-reports`,
        signature: `${HOME}/data/signature.png`,
        codeRoot: RELEASE,
        toolSpreadsheet: PICKED,
      });
  });

  it("signs in with the release's OAuth client and the data folder's token, not the checkout's", async () => {
    const ports = realPorts(TEST_PROGRAM, undefined, {
      oauthClient: `${RELEASE}/oauth-client.json`,
      googleToken: TOKEN,
    });

    await expect(ports.whoAmI()).rejects.toThrow(`Missing ${RELEASE}/oauth-client.json.`);
  });

  it("never looks in a checkout: no config.json, .secrets or .profiles", () => {
    const asked: string[] = [];
    installedLaunch({
      home: HOME,
      release: RELEASE,
      exists: (path) => {
        asked.push(path);
        return true;
      },
    });

    expect(asked.length).toBeGreaterThan(0);
    for (const path of asked) expect(path).toMatch(new RegExp(`^${HOME}/(releases/0\\.3\\.0|data)/`));
  });
});

describe("the launch", () => {
  it("makes a new token at each launch, long enough not to be guessed and safe in a URL", () => {
    const tokens = new Set(Array.from({ length: 20 }, makeLaunchToken));

    expect(tokens.size).toBe(20);
    for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("listens on, and links to, this Mac's loopback address only", () => {
    expect(LOOPBACK).toBe("127.0.0.1");
    expect(launchLink(4310, "abc_-1")).toBe("http://127.0.0.1:4310/?token=abc_-1");
  });

  // No real run would see it: a server on every address answers the launch link just the same.
  it("puts the server it starts on 127.0.0.1 only, not on every address", async () => {
    const server = await listenOnLoopback({ fetch: () => new Response("ok") }, 0);
    try {
      expect((server.address() as AddressInfo).address).toBe("127.0.0.1");
    } finally {
      server.close();
    }
  });
});
