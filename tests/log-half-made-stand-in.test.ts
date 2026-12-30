// A year's log whose making stopped part-way, on the real ports and the real Google wrappers: a server in front of the
// Google stand-in goes away at one request, before Google got it or after with the answer lost, and answers nothing until
// the next run. Synthetic data only.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { LOG_COLUMNS, LOG_TAB } from "../src/shared/log/format";
import { LogStore } from "../src/shared/log/store";
import { realPorts } from "../src/shared/real-ports";
import { logRun } from "../src/shared/write-path/cli";
import { type GoogleStandIn, startGoogleStandIn } from "./google-stand-in";
import { DEMO_PERSON, DEMO_PROGRAM } from "./helpers/log-rows";

const TOOL = "demo-tool-test";
const KIND = LOG_COLUMNS.indexOf("Kind");

let google: GoogleStandIn;
let front: Server;
let rootUrl: string;
let toolFolder: string;
/** The request the line goes away at, counted from 1 over writes and reads alike; null while it stays. */
let goesAway: { at: number; when: "before" | "after" } | null;
/** Each request that came, as `METHOD path`. */
let came: string[];

beforeEach(async () => {
  google = await startGoogleStandIn({ driveName: "Demo drive" });
  toolFolder = google.drive.addPath(["2026 Demo Finances", "Demo tool (test copy)"]);
  google.drive.placeSpreadsheet(toolFolder, TOOL, "Demo tool (test copy) – settings and state");
  goesAway = null;
  came = [];
  front = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      came.push(`${req.method} ${new URL(req.url!, "http://front").pathname}`);
      const n = came.length;
      if (goesAway !== null && (n > goesAway.at || (n === goesAway.at && goesAway.when === "before"))) {
        req.socket.destroy();
        return;
      }
      const answer = await fetch(`${google.target.rootUrl.replace(/\/$/, "")}${req.url}`, {
        method: req.method!,
        headers: {
          authorization: String(req.headers.authorization ?? ""),
          "content-type": String(req.headers["content-type"] ?? "application/json"),
        },
        ...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) }),
      });
      const body = Buffer.from(await answer.arrayBuffer());
      if (n === goesAway?.at) {
        req.socket.destroy();
        return;
      }
      res.writeHead(answer.status, { "content-type": "application/json; charset=UTF-8" }).end(body);
    })();
  });
  await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
  rootUrl = `http://127.0.0.1:${(front.address() as AddressInfo).port}/`;
});

afterEach(async () => {
  expect(google.refused, "the stand-in refused a call").toEqual([]);
  await new Promise<void>((resolve) => {
    front.closeAllConnections();
    front.close(() => resolve());
  });
  await google.stop();
});

/** The real ports, new for each run, as each start of a tool or of the app makes them. */
function ports() {
  const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
  auth.setCredentials({ access_token: "stand-in", expiry_date: Date.now() + 3_600_000 });
  return realPorts(DEMO_PROGRAM, async () => auth, { google: { rootUrl, tokenUrl: `${rootUrl}token` } });
}

const YEAR = new Date().getFullYear();

/** The log's part of a command-line run: `run started`, then `run finished`. */
async function run(runId: string): Promise<number> {
  const { logged } = logRun(
    ports(),
    { lockLine: "taken", shouldStop: () => false, runId, person: DEMO_PERSON },
    {
      via: "CLI fill-categories",
      why: "Fill categories",
      dryRun: false,
      toolSpreadsheet: { id: TOOL, isProduction: false, label: "the test tool spreadsheet" },
      version: "0.1.0",
    },
  );
  await logged!.start();
  await logged!.finish("Filled 0 categories");
  return logged!.logsMade();
}

const logFiles = () => google.drive.files.filter((f) => f.folderId === toolFolder && f.name === `Log ${YEAR}`);
const log = () => google.spreadsheets.sheet(logFiles()[0]!.id);
const rows = () =>
  log()
    .tab(LOG_TAB)
    .grid.map((r) => r.map((c) => c.text));

/** The requests that make a year's log: the drive by its name, then the log. */
const MAKING = [
  "GET /drive/v3/drives",
  `GET /drive/v3/files/${TOOL}`,
  "GET /drive/v3/files",
  "POST /drive/v3/files",
  "GET /v4/spreadsheets/<log>",
  "POST /v4/spreadsheets/<log>:batchUpdate",
];
const named = (requests: string[]) => requests.map((r) => r.replace(logFiles()[0]!.id, "<log>"));

describe("a run on the real wrappers that loses Google while it makes the year's log", () => {
  it("makes these requests", async () => {
    await run("20261114-152005-aaaaaa");
    expect(
      named(came)
        .filter((r) => r !== "GET /drive/v3/drives")
        .slice(0, 5),
    ).toEqual(MAKING.slice(1));
  });

  it.each(MAKING.flatMap((request, i) => (["before", "after"] as const).map((when) => [request, when, i] as const)))(
    "%s, %s Google did it: the next run finishes the log",
    async (request, when) => {
      // The drive is opened anew by each call, so a request is found by its name in a whole run's list.
      await run("20261114-150000-ffffff");
      const at = named(came).indexOf(request) + 1;
      google.drive.files = google.drive.files.filter((f) => f.id === TOOL);
      came = [];
      goesAway = { at, when };

      await expect(run("20261114-152005-aaaaaa")).rejects.toThrow();
      goesAway = null;
      await run("20261114-153005-bbbbbb");

      expect(logFiles()).toHaveLength(1);
      expect(log().titles()).toEqual([LOG_TAB]);
      expect(rows()[0]).toEqual([...LOG_COLUMNS]);
      expect(
        rows()
          .slice(1)
          .map((r) => r[KIND]),
      ).toEqual(["log made", "run started", "run finished"]);
    },
    20_000,
  );
});

describe("a whole log on the real wrappers", () => {
  it("is opened with one search, one read of the spreadsheet and one write, as before", async () => {
    await run("20261114-152005-aaaaaa");
    google.requests.length = 0;
    came = [];

    expect(await run("20261114-153005-bbbbbb")).toBe(0);

    const toLog = named(came).filter((r) => r !== "GET /drive/v3/drives");
    expect(toLog).toEqual([
      `GET /drive/v3/files/${TOOL}`,
      "GET /drive/v3/files",
      "GET /v4/spreadsheets/<log>",
      "POST /v4/spreadsheets/<log>:batchUpdate",
      "POST /v4/spreadsheets/<log>:batchUpdate",
    ]);
    const [search, read] = ["/drive/v3/files", `/v4/spreadsheets/${logFiles()[0]!.id}`].map(
      (path) => new URLSearchParams(google.requests.find((r) => r.path === path)!.query),
    );
    // A log in the trash is none, and only two rows of the log are read.
    expect(search!.get("q")).toContain("trashed = false");
    expect(read!.getAll("ranges")).toEqual([`'${LOG_TAB}'!1:2`]);
  });
});

describe("a file of the log's name on the real wrappers", () => {
  async function plant(tabs: Record<string, string[][]>): Promise<void> {
    const id = await google.drive.createSpreadsheet(toolFolder, `Log ${YEAR}`);
    google.spreadsheets.sheet(id).tabs = [];
    for (const [title, grid] of Object.entries(tabs)) {
      await google.spreadsheets.sheet(id).addTab(
        title,
        grid.map((r) => r.map((t) => cell(t))),
      );
    }
  }

  it.each<[string, Record<string, string[][]>]>([
    ["an empty Log tab", { [LOG_TAB]: [] }],
    ["only the header", { [LOG_TAB]: [[...LOG_COLUMNS]] }],
    ["an empty tab", { Tabellenblatt1: [] }],
  ])("is finished with %s", async (_what, tabs) => {
    await plant(tabs);

    expect(await run("20261114-153005-bbbbbb")).toBe(1);

    expect(rows()[0]).toEqual([...LOG_COLUMNS]);
    expect(
      rows()
        .slice(1)
        .map((r) => r[KIND]),
    ).toEqual(["log made", "run started", "run finished"]);
  });

  it.each<[string, Record<string, string[][]>, boolean]>([
    ["something in a tab of another name", { Sheet1: [["Shopping list"]] }, false],
    ["a chart and nothing else", { Sheet1: [] }, true],
  ])("is refused with %s, and no write is sent", async (_what, tabs, unseen) => {
    await plant(tabs);
    log().tabs[0]!.unseen = unseen;

    await expect(run("20261114-153005-bbbbbb")).rejects.toThrow("something else is written in it");

    expect(came.filter((r) => !r.startsWith("GET"))).toEqual([]);
  });

  it("reads as a log with no rows while it has no Log tab, and nothing is written", async () => {
    await plant({ Sheet1: [] });
    const p = ports();
    const drive = await p.openDrive();
    const store = new LogStore(
      { drive, openSpreadsheet: (id) => p.openSheets({ id, isProduction: false, label: "the log" }) },
      TOOL,
    );

    expect(await (await store.find(YEAR))!.read()).toEqual([]);

    expect(came.filter((r) => !r.startsWith("GET"))).toEqual([]);
  });
});
