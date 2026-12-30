// A split with marks through the real Google wrappers and the write path, over HTTP, on the Google stand-in: what an
// upload sends, a listing brings back and a mark sets are what the split relies on. Synthetic data only.

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { FakePorts } from "../src/sandbox/fakes/ports";
import { realPorts } from "../src/shared/real-ports";
import { withLog } from "../src/shared/write-path/run";
import { batchPagesName, newBatches } from "../src/tools/receipts-inbox/batches";
import { runSplit, type SplitMarks } from "../src/tools/receipts-inbox/split";
import { type GoogleStandIn, startGoogleStandIn } from "./google-stand-in";
import { DEMO_PROGRAM, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";
import { DEMO_MARKS } from "./helpers/split-marks";
import { INBOX_PATH, PARENT_PATH, pdfOf, YEAR } from "./helpers/split-world";

const DUPLICATES_PATH = [YEAR, "Duplicates"];
const MARKS: SplitMarks = { ...DEMO_MARKS, otherFolders: [DUPLICATES_PATH, [YEAR, "A folder nobody made"]] };

let google: GoogleStandIn;
let localDir: string;
/** Between the app and the stand-in: it passes every call on, and can drop the connection in place of an answer. */
let line: Server;
let lineRoot: string;
/** The upload, counted from 1 since this was set, whose answer is dropped once the stand-in has made the file. */
let lost: number | null;

beforeEach(async () => {
  google = await startGoogleStandIn({ driveName: "Demo drive" });
  localDir = mkdtempSync(join(tmpdir(), "split-"));
  lost = null;
  line = createServer((req, res) => void passOn(req, res));
  await new Promise<void>((resolve) => line.listen(0, "127.0.0.1", resolve));
  lineRoot = `http://127.0.0.1:${(line.address() as AddressInfo).port}/`;
});
afterEach(async () => {
  rmSync(localDir, { recursive: true });
  line.closeAllConnections();
  await new Promise((resolve) => line.close(resolve));
  expect(google.refused).toEqual([]);
  await google.stop();
});

async function passOn(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === "string" && !["host", "connection", "content-length", "transfer-encoding"].includes(name))
      headers.set(name, value);
  }
  const url = new URL(req.url!, google.target.rootUrl);
  const body = chunks.length > 0 ? { body: Buffer.concat(chunks) } : {};
  const answer = await fetch(url, { method: req.method!, headers, ...body });
  const bytes = Buffer.from(await answer.arrayBuffer());
  if (lost !== null && url.pathname.startsWith("/upload/") && --lost === 0) {
    req.socket.destroy();
    return;
  }
  res.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "application/json" });
  res.end(bytes);
}

it("carries on after a lost answer to page 2's upload, and marks the batch at the end", async () => {
  const fakes = {
    drive: google.drive,
    sheet: (id: string) => google.spreadsheets.sheet(id),
  } as FakePorts;
  const { tool, toolFolder } = await toolSpreadsheetIn(fakes);
  const inbox = google.drive.addPath(INBOX_PATH);
  const parent = google.drive.addPath(PARENT_PATH);
  const duplicates = google.drive.addPath(DUPLICATES_PATH);
  const md5 = google.drive.putFile(parent, "Scan 1.pdf", await pdfOf(4)).md5Checksum;
  const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
  auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });

  /** One run: the new batches, each split. */
  const run = async (id: string) => {
    const logged = withLog(
      realPorts(DEMO_PROGRAM, async () => auth, { google: { ...google.target, rootUrl: lineRoot } }),
      {
        ...demoContext(tool),
        run: id,
      },
    );
    const drive = await logged.openDrive();
    const results = [];
    for (const batch of newBatches(await drive.listFiles(parent), MARKS)) {
      results.push(
        await runSplit(
          {
            drive,
            readFile,
            writeFile,
            makeDir: (path) => mkdirSync(path, { recursive: true }),
            log: () => {},
            keys: logged,
          },
          {
            name: batch.name,
            fileId: batch.id,
            pagesAs: batchPagesName(batch.name, batch.id),
            dryRun: false,
            inboxPath: INBOX_PATH,
            localDir,
            marks: MARKS,
          },
        ),
      );
    }
    return results;
  };

  const pagesIn = (folder: string) =>
    google.drive.files.filter((f) => f.folderId === folder).map((f) => f.properties?.["demo.page"]);

  lost = 2;
  await expect(run("20261114-152001-a1b2c3")).rejects.toThrow();
  expect(lost).toBe(0);
  expect(google.drive.uploads).toHaveLength(2);
  expect(pagesIn(inbox)).toEqual(["1", "2"]);

  // One of the two is put in Duplicates before the next run.
  const page1 = google.drive.files.find((f) => f.properties?.["demo.page"] === "1")!;
  await google.drive.moveFile(page1.id, { from: inbox, to: duplicates, name: page1.name });
  lost = null;
  const [second] = await run("20261114-152002-a1b2c3");
  expect(second!.pages.map((p) => p.page)).toEqual([3, 4]);
  expect(second!.alreadyThere).toBe(2);

  expect(pagesIn(duplicates)).toEqual(["1"]);
  expect(pagesIn(inbox)).toEqual(["2", "3", "4"]);
  expect(google.drive.files.find((f) => f.name === "Scan 1.pdf")!.properties).toEqual({
    "demo.split": md5,
    "demo.pages": "4",
  });
  expect(await run("20261114-152003-a1b2c3")).toEqual([]);
  expect(
    (await logRows(fakes, toolFolder, new Date().getFullYear())).filter((r) => r.Kind === "file uploaded"),
  ).toHaveLength(4);
});
