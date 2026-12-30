// The time limits on requests to Google (src/shared/google/time-limits.ts), on the real wrappers against the Google
// stand-in: a request that is never answered is given up, a write is sent once whatever becomes of it, and one given up
// counts as one that may have landed. Made-up data only.

import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { told } from "../src/app/server/told";
import { cell } from "../src/sandbox/fakes/sheets";
import { isRateLimited, refusedByGoogle } from "../src/shared/google-errors";
import { AuthError, getAuthClient } from "../src/shared/google/auth";
import { googleClients } from "../src/shared/google/clients";
import { SharedDrive } from "../src/shared/google/drive";
import { Gmail } from "../src/shared/google/gmail";
import { Sheets } from "../src/shared/google/sheets";
import { TIME_LIMITS } from "../src/shared/google/time-limits";
import { logName } from "../src/shared/log/format";
import { LogStore } from "../src/shared/log/store";
import { startGoogleStandIn, type GoogleStandIn, type StandInRequest } from "./google-stand-in";

/** Long enough that a busy Mac still answers a request that isn't hung. */
const LIMITS = { read: 500, write: 1000, upload: 1000, token: 500 };
const SLOW = { timeout: 30_000 };
const SHEET = "demo-sheet";
const TAB = "(1) January 2026";

let standIn: GoogleStandIn;
let target: GoogleStandIn["target"];
beforeEach(async () => {
  standIn = await startGoogleStandIn({ driveName: "Demo drive" });
  target = { ...standIn.target, limits: LIMITS };
  await standIn.spreadsheets.add(SHEET).addMonth(TAB, [[cell("05.01.2026"), cell("Demo Bank"), cell("€4.40", 4.4)]]);
});
afterEach(async () => {
  expect(standIn.refused, "the stand-in refused a call").toEqual([]);
  await standIn.stop();
});

function signedIn(): OAuth2Client {
  const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
  auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });
  return auth;
}
const openSheets = (id = SHEET) => {
  const auth = signedIn();
  return new Sheets(auth, id, googleClients(auth, target).sheets, async () => {});
};
const isWrite = (r: StandInRequest): boolean => r.method !== "GET" && r.path !== "/token";
const writes = (): StandInRequest[] => standIn.requests.filter(isWrite);

async function thrownBy(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => Promise.reject(new Error("The call didn't fail")),
    (err: unknown) => err,
  );
}

/** What every caller makes of a request given up: a lost connection, with nothing known of what a write did. */
function expectLost(err: unknown): void {
  expect(err).toMatchObject({ code: "ETIMEDOUT" });
  expect([refusedByGoogle(err), isRateLimited(err)]).toEqual([false, false]);
  expect(told(err)).toBe("The app couldn't reach Google.");
}

it("gives a write longer than the 180 s Google works on one, and a read and a token 30 s for each try", () => {
  expect(TIME_LIMITS).toEqual({ read: 30_000, write: 240_000, upload: 600_000, token: 30_000 });
});

describe("a read", () => {
  it("that is never answered once comes through at the client's own next try", SLOW, async () => {
    standIn.hang(() => true);
    expect((await openSheets().listTabs()).map((t) => t.title)).toEqual([TAB]);
    expect(standIn.requests).toHaveLength(2);
  });

  it.each([
    ["is never answered", undefined],
    ["stops half-way through its answer", "half" as const],
  ])("that %s is given up after three tries, and the next one works", SLOW, async (_what, after) => {
    standIn.hang(() => true, { times: 3, after });
    const sheets = openSheets();
    expectLost(await thrownBy(sheets.readCells(TAB)));
    expect(standIn.requests).toHaveLength(3);
    expect((await sheets.readCells(TAB))[1]![1]!.text).toBe("Demo Bank");
  });

  it("keeps what Google says when it refuses", async () => {
    const err = await thrownBy(openSheets("not-there").listTabs());
    expect(err).toMatchObject({ status: 404, response: { data: { error: { code: 404 } } } });
  });
});

describe("a write that is never answered is sent once and may have landed", () => {
  const drive = () => SharedDrive.open(signedIn(), "Demo drive", target);
  const KINDS: [string, () => Promise<unknown>][] = [
    [
      "cells",
      async () => {
        const sheets = openSheets();
        const { sheetId } = await sheets.getTab(TAB);
        await sheets.writeCells(sheetId, [{ row: 1, col: 3, value: { kind: "text", text: "Bank Fees" } }]);
      },
    ],
    ["a new folder", async () => (await drive()).createFolder(standIn.drive.addPath(["Demo"]), "New")],
    [
      "a moved file",
      async () => {
        const [from, to] = [standIn.drive.addPath(["Inbox"]), standIn.drive.addPath(["Month"])];
        standIn.drive.addScan(from, "scan-1", "Scan 0001.pdf", "md5-1");
        await (await drive()).moveFile("scan-1", { from, to, name: "Demo.pdf" });
      },
    ],
    [
      "an uploaded file",
      async () => {
        const folderId = standIn.drive.addPath(["Demo"]);
        const bytes = new TextEncoder().encode("%PDF-demo");
        await (await drive()).upload({ folderId, name: "demo.pdf", mimeType: "application/pdf", bytes });
      },
    ],
    ["a new label", async () => new Gmail(signedIn(), target).ensureLabel("Demo")],
  ];

  describe.each(KINDS)("%s", (_what, write) => {
    it.each([undefined, "landed" as const, "half" as const])("(%s)", SLOW, async (after) => {
      standIn.hang(isWrite, { after });
      expectLost(await thrownBy(write()));
      expect(writes()).toHaveLength(1);
      // The way is free again.
      expect(await openSheets().listTabs()).toHaveLength(1);
      expect(writes()).toHaveLength(1);
    });
  });

  // The app never deletes; the client would send a DELETE and a PUT again by itself, as it does a GET.
  it("a call the client itself takes for one it may repeat", SLOW, async () => {
    standIn.hang(isWrite, { times: 3 });
    expectLost(await thrownBy(googleClients(signedIn(), target).drive.files.delete({ fileId: "demo" })));
    expect(writes()).toHaveLength(1);
  });

  it.each([undefined, "landed" as const])(
    "a year's new log, which isn't made a second time (%s)",
    SLOW,
    async (after) => {
      const folder = standIn.drive.addPath(["Tool"]);
      standIn.drive.placeSpreadsheet(folder, "demo-tool", "Demo tool");
      const store = new LogStore({ drive: await drive(), openSpreadsheet: async (id) => openSheets(id) }, "demo-tool");
      const open = () => store.open(2026, () => []);
      standIn.hang(isWrite, { after });
      expectLost(await thrownBy(open()));
      expect(writes()).toHaveLength(1);
      const again = open();
      if (after === undefined)
        await expect(again).rejects.toThrow(`Google didn't say whether it made ${logName(2026)}`);
      else expect((await again).made).toBe(true); // It is there, half made, so this one finishes it.
      expect(standIn.drive.files.filter((f) => f.name === logName(2026))).toHaveLength(after === undefined ? 0 : 1);
    },
  );
});

describe("a slow line", () => {
  let stop: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await stop?.();
    stop = null;
  });
  async function google(answer: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ rootUrl: string }> {
    const server = createServer(answer);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    stop = () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    };
    return { rootUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` };
  }

  it("takes a large file up, though it takes longer than another write may", SLOW, async () => {
    const bytes = new Uint8Array(12_000_000).fill(1);
    let got = 0;
    let took = 0;
    const at = await google((req, res) => {
      const began = performance.now();
      const json = (body: unknown) =>
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
      if (req.method === "GET") return void json({ drives: [{ id: "drive", name: "Demo drive" }] });
      // At most 600 KB, then a pause.
      let sincePause = 0;
      req.on("data", (chunk: Buffer) => {
        got += chunk.length;
        sincePause += chunk.length;
        if (sincePause < 600_000) return;
        sincePause = 0;
        req.pause();
        setTimeout(() => req.resume(), 100);
      });
      req.on("end", () => {
        took = performance.now() - began;
        json({ id: "demo" });
      });
    });
    const limits = { ...LIMITS, write: 700, upload: 20_000 };
    const drive = await SharedDrive.open(signedIn(), "Demo drive", { ...at, limits });
    const file = await drive.upload({ folderId: "folder", name: "demo.pdf", mimeType: "application/pdf", bytes });
    expect(file.id).toBe("demo");
    expect(got).toBeGreaterThan(bytes.length);
    expect(took).toBeGreaterThan(limits.write);
  });

  describe("a file that takes longer to come than another read may", () => {
    const FILE = "%PDF-demo";
    /** Google answers a file, or an email's attachment, after `ms`, or never; anything else at once. */
    const slowFiles = (ms: number | null) =>
      google((req, res) => {
        const { pathname, searchParams } = new URL(req.url!, "http://google");
        const json = (body: unknown) =>
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
        const isAttachment = pathname.includes("/attachments/");
        if (!isAttachment && searchParams.get("alt") !== "media") {
          return void json({ drives: [{ id: "drive", name: "Demo drive" }] });
        }
        if (ms === null) return;
        const file = () =>
          isAttachment
            ? json({ data: Buffer.from(FILE).toString("base64url") })
            : res.writeHead(200, { "content-type": "application/pdf" }).end(FILE);
        setTimeout(file, ms);
      });
    const readers = async (at: { rootUrl: string }) => {
      const to = { ...at, limits: LIMITS };
      const drive = await SharedDrive.open(signedIn(), "Demo drive", to);
      const gmail = new Gmail(signedIn(), to);
      return {
        "from Drive": async (limitMs?: number) => Buffer.from(await drive.readBytes("file", 1000, limitMs)),
        "with an email": (limitMs?: number) => gmail.getAttachment("message", "attachment", limitMs),
      };
    };

    it.each(["from Drive", "with an email"] as const)("comes whole %s", SLOW, async (from) => {
      const read = await readers(await slowFiles(2 * LIMITS.read));
      expect((await read[from]()).toString()).toBe(FILE);
    });

    it.each(["from Drive", "with an email"] as const)(
      "fails at its own limit %s, if it never comes",
      SLOW,
      async (from) => {
        const read = await readers(await slowFiles(null));
        const err = await thrownBy(read[from](300));
        expect([refusedByGoogle(err), told(err)]).toEqual([false, "The app couldn't reach Google."]);
      },
    );
  });

  it("gives an upload up that nothing takes any more, and sends it once", SLOW, async () => {
    let calls = 0;
    const at = await google((req, res) => {
      if (req.method !== "GET") return void (calls++, req.pause());
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ drives: [{ id: "drive", name: "Demo drive" }] }));
    });
    const drive = await SharedDrive.open(signedIn(), "Demo drive", { ...at, limits: LIMITS });
    const bytes = new Uint8Array(12_000_000);
    expectLost(
      await thrownBy(drive.upload({ folderId: "folder", name: "demo.pdf", mimeType: "application/pdf", bytes })),
    );
    expect(calls).toBe(1);
  });
});

describe("a refresh of the token that is never answered", () => {
  const isToken = (r: StandInRequest): boolean => r.path === "/token";
  /** A sign-in whose token ran out a minute ago, or is good for an hour. */
  function storedSignIn(isExpired: boolean) {
    const dir = mkdtempSync(join(tmpdir(), "time-limits-"));
    const paths = { oauthClient: join(dir, "oauth-client.json"), googleToken: join(dir, "google-token.json") };
    writeFileSync(paths.oauthClient, JSON.stringify({ installed: { client_id: "made-up", client_secret: "made-up" } }));
    const expiry = Date.now() + (isExpired ? -60_000 : 3_600_000);
    writeFileSync(
      paths.googleToken,
      JSON.stringify({ access_token: "made-up", refresh_token: "made-up-refresh", expiry_date: expiry }),
    );
    return paths;
  }

  it("is a lost connection, not a sign-in that Google took back, and the next try signs in", SLOW, async () => {
    const paths = storedSignIn(true);
    standIn.hang(isToken, { times: 3 });
    const err = await thrownBy(getAuthClient(paths, target));
    expectLost(err);
    expect(err).not.toBeInstanceOf(AuthError);
    expect((await getAuthClient(paths, target)).credentials.access_token).toBe("stand-in-access-1");
  });

  it("before a write leaves the write unsent, and the next request refreshes again", SLOW, async () => {
    const auth = await getAuthClient(storedSignIn(false), target);
    auth.setCredentials({ ...auth.credentials, expiry_date: Date.now() - 60_000 });
    const sheets = new Sheets(auth, SHEET, googleClients(auth, target).sheets);
    standIn.hang(isToken, { times: 3 });
    expectLost(await thrownBy(sheets.addTab("New")));
    expect(writes()).toEqual([]);
    expect(await sheets.listTabs()).toHaveLength(1);
    expect(standIn.requests.at(-1)!.token).toBe("stand-in-access-1");
  });

  // The write's own limit holds for it, not the token's shorter one.
  it("has a limit that doesn't cut the calls made with that sign-in", SLOW, async () => {
    const auth = await getAuthClient(storedSignIn(false), { ...target, limits: { ...LIMITS, token: 50 } });
    const at = { ...target, limits: { ...LIMITS, write: 1500 } };
    const sheets = new Sheets(auth, SHEET, googleClients(auth, at).sheets);
    standIn.hang(isWrite);
    const began = performance.now();
    expectLost(await thrownBy(sheets.addTab("New")));
    expect(performance.now() - began).toBeGreaterThan(1400);
  });
});
