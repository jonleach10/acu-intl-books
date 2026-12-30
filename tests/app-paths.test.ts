// The installed app's own folders (#78, plan 78 §4.2): every path from the app's home, the data folder's five things,
// and nothing an update replaces inside the data folder.

import { describe, expect, it } from "vitest";
import { appPaths, releaseFiles } from "../src/app/server/paths";

const HOME = "/Users/someone/Library/Application Support/ACU Intl Books";

/** Every path appPaths gives, flattened, so a new one is checked without changing this test. */
function allPaths(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value === "function") return [];
  return Object.values(value as Record<string, unknown>).flatMap(allPaths);
}

describe("appPaths", () => {
  it("puts every path under the home", () => {
    const { home, ...rest } = appPaths(HOME);
    const paths = allPaths(rest);

    expect(home).toBe(HOME);
    expect(paths.length).toBeGreaterThan(10);
    for (const path of paths) expect(path.startsWith(`${HOME}/`)).toBe(true);
  });

  it("keeps exactly five things in the data folder: the Google token, the Amazon profile, the signature, the cache and the tool spreadsheet's ID", () => {
    const { data } = appPaths(HOME);

    expect(data).toEqual({
      dir: `${HOME}/data`,
      googleToken: `${HOME}/data/google-token.json`,
      amazonProfile: `${HOME}/data/amazon`,
      signature: `${HOME}/data/signature.png`,
      cache: `${HOME}/data/cache`,
      toolSpreadsheet: `${HOME}/data/tool-spreadsheet.json`,
    });
  });

  it("puts nothing an update touches inside the data folder, and nothing of the data folder inside a release", () => {
    const paths = appPaths(HOME);
    const outsideData = allPaths({ ...paths, data: {} });
    const dataPaths = allPaths(paths.data);

    for (const path of outsideData) expect(path.startsWith(`${HOME}/data/`)).toBe(false);
    for (const path of dataPaths) {
      expect(path.startsWith(`${HOME}/releases/`)).toBe(false);
      expect(path.startsWith(`${HOME}/current/`)).toBe(false);
      expect(path.startsWith(`${HOME}/previous/`)).toBe(false);
    }
  });

  it("names the releases, their two links, Node by version and Chromium's folder", () => {
    const paths = appPaths(HOME);

    expect(paths.releases).toBe(`${HOME}/releases`);
    expect(paths.release("0.3.0")).toBe(`${HOME}/releases/0.3.0`);
    expect(paths.current).toBe(`${HOME}/current`);
    expect(paths.previous).toBe(`${HOME}/previous`);
    expect(paths.node("26.12.1")).toBe(`${HOME}/node/v26.12.1`);
    expect(paths.browsers).toBe(`${HOME}/browsers`);
  });

  it("keeps the launcher's run files and the logs, problem reports among them, outside the data folder", () => {
    const { run, logs } = appPaths(HOME);

    expect(run).toEqual({
      dir: `${HOME}/run`,
      serverJson: `${HOME}/run/server.json`,
      updateJson: `${HOME}/run/update.json`,
    });
    expect(logs).toEqual({
      dir: `${HOME}/logs`,
      launchLog: `${HOME}/logs/launch.log`,
      serverLog: `${HOME}/logs/server.log`,
      problemReports: `${HOME}/logs/problem-reports`,
    });
  });

  it("refuses a version that isn't three numbers, so no name can reach outside its folder", () => {
    const paths = appPaths(HOME);

    expect(() => paths.release("../data")).toThrow(/version/);
    expect(() => paths.node("26")).toThrow(/version/);
  });

  it("refuses a home that isn't an absolute path", () => {
    expect(() => appPaths("ACU Intl Books")).toThrow(/absolute/);
  });

  it("drops a trailing slash from the home", () => {
    expect(appPaths(`${HOME}/`).data.dir).toBe(`${HOME}/data`);
  });
});

describe("releaseFiles", () => {
  it("finds the screens, the OAuth client and the release's own files inside the release", () => {
    expect(releaseFiles(`${HOME}/releases/0.3.0`)).toEqual({
      dir: `${HOME}/releases/0.3.0`,
      screens: `${HOME}/releases/0.3.0/screens`,
      oauthClient: `${HOME}/releases/0.3.0/oauth-client.json`,
      releaseJson: `${HOME}/releases/0.3.0/release.json`,
      changesJson: `${HOME}/releases/0.3.0/changes.json`,
    });
  });
});
