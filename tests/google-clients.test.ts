// googleClients (src/shared/google/clients.ts): the one maker of googleapis clients. A target's rootUrl goes on all
// three clients and on every media upload; with none, a request goes to Google's hosts as before, which the network
// guard refuses here, naming the host. The address comes only from callers' code. Synthetic values only.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { OAuth2Client } from "google-auth-library";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { googleClients } from "../src/shared/google/clients";
import { importsOf, namesGoogleapis, REPO_ROOT, sourceFiles, valueImports } from "./helpers/source-imports";

/** An OAuth client with a made-up access token valid for an hour, so no call asks for a refresh. */
function signedIn(): OAuth2Client {
  const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
  auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });
  return auth;
}

const seen: string[] = [];
let server: Server;
let rootUrl: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      seen.push(`${req.method} ${new URL(req.url ?? "/", "http://x").pathname}`);
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  rootUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("googleClients with a target", () => {
  it("sends each client's calls to the target's rootUrl", async () => {
    const { drive, sheets, gmail } = googleClients(signedIn(), { rootUrl });
    seen.length = 0;
    await drive.about.get({ fields: "user(emailAddress)" });
    await sheets.spreadsheets.get({ spreadsheetId: "demo-sheet" });
    await gmail.users.labels.list({ userId: "me" });
    expect(seen).toEqual(["GET /drive/v3/about", "GET /v4/spreadsheets/demo-sheet", "GET /gmail/v1/users/me/labels"]);
  });

  it("takes the rootUrl without its closing slash too", async () => {
    const { drive } = googleClients(signedIn(), { rootUrl: rootUrl.slice(0, -1) });
    seen.length = 0;
    await drive.about.get({ fields: "user(emailAddress)" });
    expect(seen).toEqual(["GET /drive/v3/about"]);
  });

  it("gives the options a media upload needs, so the upload reaches the target too", async () => {
    const { drive, upload } = googleClients(signedIn(), { rootUrl });
    seen.length = 0;
    await drive.files.create(
      { requestBody: { name: "demo.pdf" }, media: { mimeType: "application/pdf", body: Readable.from(["%PDF-demo"]) } },
      upload,
    );
    expect(seen).toEqual(["POST /upload/drive/v3/files"]);
  });

  // Why `upload` exists (#252, measured): googleapis sends a media upload by the call's own root, so with the target's
  // rootUrl on the client only, the upload heads for Google. The guard refuses it, so nothing leaves.
  it("without the upload options, a media upload heads for Google: the client's rootUrl alone doesn't carry it", async () => {
    const { drive } = googleClients(signedIn(), { rootUrl });
    seen.length = 0;
    await expect(
      drive.files.create({
        requestBody: { name: "demo.pdf" },
        media: { mimeType: "application/pdf", body: Readable.from(["%PDF-demo"]) },
      }),
    ).rejects.toThrow("refused a connection to www.googleapis.com");
    expect(seen).toEqual([]);
  });
});

describe("googleClients with no target", () => {
  it("sends every call to Google's hosts, as before: here the network guard refuses each, naming the host", async () => {
    const { drive, sheets, gmail, upload } = googleClients(signedIn());
    expect(upload).toEqual({});
    await expect(drive.about.get({ fields: "user(emailAddress)" })).rejects.toThrow(
      "refused a connection to www.googleapis.com",
    );
    await expect(sheets.spreadsheets.get({ spreadsheetId: "demo-sheet" })).rejects.toThrow(
      "refused a connection to sheets.googleapis.com",
    );
    await expect(gmail.users.labels.list({ userId: "me" })).rejects.toThrow(
      "refused a connection to gmail.googleapis.com",
    );
  });

  it("sends a media upload given its upload options to Google too: here the network guard refuses it", async () => {
    const { drive, upload } = googleClients(signedIn());
    seen.length = 0;
    await expect(
      drive.files.create(
        {
          requestBody: { name: "demo.pdf" },
          media: { mimeType: "application/pdf", body: Readable.from(["%PDF-demo"]) },
        },
        upload,
      ),
    ).rejects.toThrow("refused a connection to www.googleapis.com");
    expect(seen).toEqual([]);
  });
});

describe("the options each client holds", () => {
  it.each([
    ["with no target, the sign-in and what every request keeps to", undefined, {}],
    ["with a target, its rootUrl too", { rootUrl: "http://127.0.0.1:9" }, { rootUrl: "http://127.0.0.1:9/" }],
  ])("%s", (_what, target, more) => {
    const auth = signedIn();
    const { drive, sheets, gmail } = googleClients(auth, target);
    // The time limit (tests/google-time-limits.test.ts), and no call but a GET ever sent again by the client itself.
    const own = { adapter: expect.any(Function), retryConfig: { httpMethodsToRetry: ["GET"] } };
    for (const { context } of [drive, sheets, gmail]) {
      expect(context._options).toEqual({ auth, ...own, ...more });
      expect(context._options.auth).toBe(auth);
      // The options all of Google's clients would share. The package has a place for them; the app sets none.
      expect(context.google?._options ?? {}).toEqual({});
    }
  });
});

describe("where googleapis clients are made", () => {
  const read = (path: string) => readFileSync(join(REPO_ROOT, path), "utf8");

  /** True when a file could make a client: it loads any part of Google's API package, or calls its maker. */
  const makesClients = (source: string): boolean =>
    valueImports(source).some(namesGoogleapis) || /\bgoogle\s*\.\s*(drive|sheets|gmail)\s*\(/.test(source);

  it("makes them only in clients.ts: no wrapper, tool, app file or script builds one itself", () => {
    const builders = [...sourceFiles("src"), ...sourceFiles("scripts")].filter((path) => makesClients(read(path)));
    expect(builders).toEqual(["src/shared/google/clients.ts"]);
  });

  it("knows a maker by either way of importing it, and passes types", () => {
    for (const source of [
      'import { google } from "googleapis";',
      'const drive = google.drive({ version: "v3", auth });',
      'import { drive } from "googleapis/build/src/apis/drive/index.js";',
      'import { drive_v3 } from "googleapis/build/src/apis/drive/v3";',
      'import {\n  sheets,\n  type sheets_v4,\n} from "googleapis/build/src/apis/sheets";',
      'export { gmail } from "googleapis/build/src/apis/gmail/index.js";',
      'const { gmail } = await import("googleapis/build/src/apis/gmail/index.js");',
      'import { sheets } from "@googleapis/sheets";',
    ])
      expect(makesClients(source), source).toBe(true);
    expect(makesClients('import type { drive_v3 } from "googleapis/build/src/apis/drive/v3";')).toBe(false);
  });

  it.each(["clients.ts", "time-limits.ts"])(
    "takes the address and the limits only from its callers: %s reads no environment variable, file or config",
    (file) => {
      expect(read(`src/shared/google/${file}`)).not.toMatch(/process\.env|node:fs|readFile|\/config"/);
    },
  );

  it("gives the app's entry points no target: index.ts and main.ts never name a rootUrl, a token URL or limits", () => {
    for (const entry of ["src/app/server/index.ts", "src/app/server/main.ts"]) {
      expect(read(entry), entry).not.toMatch(/rootUrl|tokenUrl|GoogleTarget|\bgoogle:|\blimits:/);
    }
  });
});

// Plain "googleapis" brings the types of every Google API: about four million lines for each project the type check
// reads, against a quarter of a million for the three the app uses. One such import, a type's included, brings it back.
describe("how much of googleapis is imported", () => {
  const ONE_API = /^googleapis\/build\/src\/apis\/(drive|sheets|gmail)(\/|$)/;
  const REQUIRED = /^\s*(?:import|export|const|let|var)\b[^"'\n]*\brequire\s*\(\s*["']([^"']+)["']/gm;

  /** Each import of the package, types too, that reaches past the app's three APIs. */
  const tooMuch = (source: string): string[] =>
    [...importsOf(source).map((i) => i.specifier), ...[...source.matchAll(REQUIRED)].map((m) => m[1]!)].filter(
      (s) => /(^|\/)googleapis(\/|$)/i.test(s) && !ONE_API.test(s),
    );

  it("is Drive, Sheets and Gmail, each by its own path: nothing imports plain googleapis, not even a type", () => {
    const files = [
      ...["src", "scripts", "tests"].flatMap((dir) => sourceFiles(dir)),
      ...readdirSync(REPO_ROOT).filter((name) => /\.[cm]?[jt]s$/.test(name)),
    ];
    const offenders = files.flatMap((path) =>
      tooMuch(readFileSync(join(REPO_ROOT, path), "utf8")).map((s) => `${path}: ${s}`),
    );
    expect(
      offenders,
      'Import the one API instead, such as import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4"',
    ).toEqual([]);
  });

  it("knows the whole package however it's imported, and passes the three APIs", () => {
    // Apart, so that the test above doesn't take the one that may stand anywhere on a line for an import of this file.
    const whole = "googleapis";
    for (const source of [
      'import { google } from "googleapis";',
      'import type { sheets_v4 } from "googleapis";',
      'export type { drive_v3 } from "googleapis";',
      'import "googleapis";',
      `type Google = typeof import("${whole}");`,
      'import google = require("googleapis");',
      'import type { sheets_v4 } from "googleapis/build/src/index";',
      'import type { sheets_v4 } from "googleapis/build/src/apis";',
      'import type { calendar_v3 } from "googleapis/build/src/apis/calendar/v3";',
    ])
      expect(tooMuch(source), source).toHaveLength(1);
    for (const source of [
      'import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";',
      'import { drive, type drive_v3 } from "googleapis/build/src/apis/drive/index.js";',
      'import "googleapis/build/src/apis/gmail/index.js";',
      'import { OAuth2Client } from "google-auth-library";',
    ])
      expect(tooMuch(source), source).toEqual([]);
  });
});
