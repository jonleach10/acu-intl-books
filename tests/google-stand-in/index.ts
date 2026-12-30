// The Google stand-in (#252): an HTTP server on 127.0.0.1 that answers Drive, Sheets and Gmail as Google does, over
// the sandbox's fakes, so the real wrappers, googleapis and the app's real start run in tests with no account and no
// network. Point the code at it with its `target` (googleClients, realPorts, startApp's launch, getAuthClient's
// tokenUrl). The test network guard (tests/setup-network-guard.ts) refuses anything that still tries to leave.
//
// One model: a FakeInboxDrive (its `spreadsheets` are the sheets) and a FakeGmail, which tests seed with the fakes'
// own helpers before or during a test, and read afterwards. Anything the stand-in doesn't support (an endpoint, a
// parameter, a Drive query clause, a Gmail search, a batchUpdate request kind) gets a 400 naming it, kept in
// `refused`, so the test fails rather than passing on a guess.
//
//   const standIn = await startGoogleStandIn({ driveName: "Demo drive" });
//   standIn.drive.addPath([...]);                      // seed
//   const clients = googleClients(auth, standIn.target);
//   ...
//   await standIn.stop();
//
// Synthetic data only. Weakening it, or the guard, is door 12.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { MemoryDisk } from "../../src/sandbox/fakes/disk";
import { FakeInboxDrive } from "../../src/sandbox/fakes/drive";
import { FakeGmail } from "../../src/sandbox/fakes/gmail";
import type { FakeSpreadsheets } from "../../src/sandbox/fakes/spreadsheets";
import type { GoogleTarget } from "../../src/shared/google/clients";
import { driveCall, type DriveModel, type DriveSpace } from "./drive";
import { gmailCall } from "./gmail";
import { type Answer, type Call, GoogleError, Unsupported } from "./http";
import { sheetsCall } from "./sheets";

export interface StandInOptions {
  /** The Drive it answers over, its spreadsheets included; an empty one with a disk when absent. */
  drive?: FakeInboxDrive;
  /** The Gmail it answers over; an empty one when absent. */
  gmail?: FakeGmail;
  /** The shared drive's name, as drives.list finds it. Default "Demo drive". */
  driveName?: string;
  /**
   * What the Drive's root is (drive.ts): a shared drive, the default, or the signed-in account's My Drive root, for
   * My Drive mode (#337).
   */
  space?: DriveSpace;
  /** The signed-in account about.get gives. */
  account?: { displayName: string; emailAddress: string };
  /** The most items one page of a list holds, whatever the call asks: a small one makes the wrappers page. */
  pageLimit?: number;
}

/** One request as the stand-in received it. */
export interface StandInRequest {
  method: string;
  path: string;
  /** The query string, as sent. */
  query: string;
  /** The access token it carried, or null. */
  token: string | null;
}

export interface GoogleStandIn {
  /** The address to give googleClients, realPorts or startApp: the API root and the token URL. */
  target: GoogleTarget & { tokenUrl: string };
  drive: FakeInboxDrive;
  /** The drive's spreadsheets: what spreadsheets.get and batchUpdate answer over. */
  spreadsheets: FakeSpreadsheets;
  gmail: FakeGmail;
  /** Every request, in order, the token endpoint's included. */
  requests: StandInRequest[];
  /** Every 400 for something the stand-in doesn't support, in order. */
  refused: string[];
  /** What Drive says a file's size is, by ID, where a test wants it wrong; null for no size. */
  sizes: Map<string, string | null>;
  /** Every access token the token endpoint gave. */
  tokensIssued: string[];
  /** When true, the token endpoint refuses a refresh as Google does a revoked token (invalid_grant). */
  refuseRefresh: boolean;
  /** When true, every API call is refused as Google does one whose access token was withdrawn before it ran out: 401. */
  refuseAccess: boolean;
  /** An access token that has run out on Google's side: a call with it is refused with a 401, any other goes on. */
  staleToken: string | null;
  /** The next `times` API calls get Google's per-minute quota refusal, 429. */
  failNext(status: 429, times?: number): void;
  /**
   * The next `times` requests that `which` takes, one by default, are never answered, and their connection stays open.
   * With `after`, the request is carried out first ("landed"), or its answer stops half-way ("half").
   */
  hang(which: (request: StandInRequest) => boolean, opts?: { times?: number; after?: "landed" | "half" }): void;
  stop(): Promise<void>;
}

const DEMO_ACCOUNT = { displayName: "Demo admin", emailAddress: "admin@example.org" };

/** The quota refusal as Sheets words it. */
const QUOTA_MESSAGE =
  "Quota exceeded for quota metric 'Read requests' and limit 'Read requests per minute per user' of service 'sheets.googleapis.com'.";

export async function startGoogleStandIn(opts: StandInOptions = {}): Promise<GoogleStandIn> {
  const drive = opts.drive ?? new FakeInboxDrive(new MemoryDisk());
  const gmail = opts.gmail ?? new FakeGmail();
  const model: DriveModel = {
    drive,
    space: opts.space ?? "shared-drive",
    driveName: opts.driveName ?? "Demo drive",
    account: opts.account ?? DEMO_ACCOUNT,
    pageLimit: opts.pageLimit ?? 1000,
    sizes: new Map(),
  };
  let failures = 0;
  const hangs: { which: (request: StandInRequest) => boolean; times: number; after?: "landed" | "half" }[] = [];

  const standIn: Omit<GoogleStandIn, "target" | "stop"> = {
    drive,
    spreadsheets: drive.spreadsheets,
    gmail,
    requests: [],
    refused: [],
    sizes: model.sizes,
    tokensIssued: [],
    refuseRefresh: false,
    refuseAccess: false,
    staleToken: null,
    failNext: (_status, times = 1) => void (failures += times),
    hang: (which, { times = 1, after } = {}) => void hangs.push({ which, times, after }),
  };

  const answer = async (call: Call): Promise<Answer> => {
    if (call.path === "/token") return token(call);
    const bearer = /^Bearer (.+)$/.exec(String(call.headers.authorization ?? ""))?.[1];
    if (bearer === undefined) {
      throw new GoogleError(
        401,
        "Request is missing required authentication credential. Expected OAuth 2 access token.",
      );
    }
    if (standIn.refuseAccess || bearer === standIn.staleToken) {
      throw new GoogleError(
        401,
        "Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential.",
      );
    }
    if (failures > 0) {
      failures--;
      throw new GoogleError(429, QUOTA_MESSAGE);
    }
    const answered =
      driveCall(model, call) ?? sheetsCall(drive.spreadsheets, call) ?? gmailCall(gmail, call, model.pageLimit);
    if (answered === null) throw new Unsupported(`${call.method} ${call.path}`);
    return answered;
  };

  /** Google's token endpoint, for a refresh: a new access token each time. */
  const token = async (call: Call): Promise<Answer> => {
    const form = new URLSearchParams(call.body.toString("utf8"));
    if (call.method !== "POST" || form.get("grant_type") !== "refresh_token" || !form.get("refresh_token")) {
      return {
        status: 400,
        json: { error: "unsupported_grant_type", error_description: "The stand-in answers refreshes only" },
      };
    }
    if (standIn.refuseRefresh) {
      return { status: 400, json: { error: "invalid_grant", error_description: "Token has been expired or revoked." } };
    }
    const access = `stand-in-access-${standIn.tokensIssued.length + 1}`;
    standIn.tokensIssued.push(access);
    return { json: { access_token: access, expires_in: 3599, token_type: "Bearer", scope: "stand-in" } };
  };

  const server = createServer((req, res) => void handle(req, res));
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const url = new URL(req.url ?? "/", "http://stand-in");
    const call: Call = {
      method: req.method ?? "GET",
      path: decodeURIComponent(url.pathname),
      params: url.searchParams,
      headers: req.headers,
      body: Buffer.concat(chunks),
    };
    const request: StandInRequest = {
      method: call.method,
      path: call.path,
      query: url.search.replace(/^\?/, ""),
      token: /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""))?.[1] ?? null,
    };
    standIn.requests.push(request);
    const hung = hangs.find((h) => h.times > 0 && h.which(request));
    if (hung !== undefined) hung.times--;
    if (hung !== undefined && hung.after === undefined) return;
    let reply: Answer;
    try {
      reply = await answer(call);
    } catch (err) {
      const error =
        err instanceof GoogleError ? err : new GoogleError(500, err instanceof Error ? err.message : String(err));
      if (error instanceof Unsupported) standIn.refused.push(error.message);
      reply = { status: error.status, json: error.body() };
    }
    if (hung?.after === "landed") return;
    const [type, body] =
      "bytes" in reply
        ? [reply.type, Buffer.from(reply.bytes)]
        : ["application/json; charset=UTF-8", Buffer.from(JSON.stringify(reply.json))];
    res.writeHead(reply.status ?? 200, { "content-type": type });
    if (hung?.after === "half") res.write(body.subarray(0, body.length / 2));
    else res.end(body);
  };

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const rootUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return Object.assign(standIn as GoogleStandIn, {
    target: { rootUrl, tokenUrl: `${rootUrl}token` },
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  });
}
