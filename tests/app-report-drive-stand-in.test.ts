// A problem report saved in Google Drive through the real ports and the real Google wrappers, on the Google stand-in: the
// folder, both files' bytes, the log's rows and Send Again, as googleapis sends them. What each failure says is
// tests/app-report-drive.test.ts's, on the fakes. Synthetic data only.

import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ReportPreview, ReportSent } from "../src/app/api";
import { REPORTS_FOLDER, reportsInDrive } from "../src/app/server/report-drive";
import { FakeReportFiles } from "../src/sandbox/fakes/report-files";
import { headerRow } from "../src/sandbox/fakes/sheets";
import { buildLogRow, LOG_TAB } from "../src/shared/log/format";
import { LogStore } from "../src/shared/log/store";
import { realPorts } from "../src/shared/real-ports";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { type GoogleStandIn, startGoogleStandIn } from "./google-stand-in";
import { buildApp, post, PROGRAM, TOOL } from "./helpers/app-context";
import { fillSettings } from "./helpers/settings";

let google: GoogleStandIn;
let toolFolder: string;

beforeEach(async () => {
  google = await startGoogleStandIn({ driveName: "Demo drive", pageLimit: 2 });
  toolFolder = google.drive.addPath(["2026 Demo Finances", "Demo test", "Demo tool (test copy)"]);
  google.drive.placeSpreadsheet(toolFolder, TOOL, "Demo tool (test copy) – settings and state");
  const sheet = (id: string) => google.spreadsheets.sheet(id);
  await sheet(TOOL).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  await fillSettings({ sheet }, TOOL, PROGRAM);
  // A send never makes the year's log: a run has.
  const now = new Date();
  await new LogStore({ drive: google.drive, openSpreadsheet: async (id) => sheet(id) }, TOOL).open(
    now.getFullYear(),
    () =>
      buildLogRow({
        time: now,
        offsetMinutes: -now.getTimezoneOffset(),
        run: "20260102-100000-aaaaaa",
        person: "Support S (support@example.org)",
        why: "The first change of the year starts its log",
        change: "",
        kind: "log made",
        where: "Drive",
        via: "CLI fill-categories",
        version: "0.1.0",
      }),
  );
});
afterEach(async () => {
  expect(google.refused, "the stand-in refused a call").toEqual([]);
  await google.stop();
});

function build() {
  const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
  auth.setCredentials({ access_token: "stand-in", expiry_date: Date.now() + 3_600_000 });
  const files = new FakeReportFiles();
  const built = buildApp({
    reportFiles: files,
    reportsInDrive,
    ports: (program) => realPorts(program, async () => auth, { google: google.target }),
  });
  const ask = async <T>(path: string, body: unknown): Promise<T> => {
    const res = await post(built.app, `/api/problems/report/${path}`, body);
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };
  const preview = () => {
    const { id } = built.ctx.problems.recordError(new Error("CanaryErrorWords, Größe, €"), { source: "months" });
    return ask<ReportPreview>("preview", { problemId: id, words: "Größe, €, 🙂" });
  };
  return { ...built, files, ask, preview };
}

const filed = () =>
  google.drive.files
    .filter((f) => google.drive.folders.some((d) => d.id === f.folderId && d.name === REPORTS_FOLDER))
    .map((f) => ({
      name: f.name,
      type: f.mimeType,
      text: Buffer.from(google.drive.bytes.get(f.id)!).toString("utf8"),
    }));

function logKinds(): string[] {
  const year = new Date().getFullYear();
  const log = google.drive.files.find((f) => f.folderId === toolFolder && f.name === `Log ${year}`)!;
  const [header, ...rows] = google.spreadsheets.sheet(log.id).tab(LOG_TAB).grid;
  const kind = header!.findIndex((c) => c.text === "Kind");
  return rows.map((r) => r[kind]!.text);
}

describe("a report on the real Google wrappers", () => {
  it("lands in the Tool folder with its error's file, each logged, and a second one goes beside it", async () => {
    const { ask, preview, files, served } = build();
    const shown = await preview();

    expect([await ask<ReportSent>("send", { previewId: shown.previewId }), served]).toMatchObject([
      { saved: "drive" },
      [],
    ]);

    const id = shown.reportName.replace("Problem report ", "");
    const names = [`${id}-error.txt`, `${id}.txt`];
    expect(filed()).toEqual(names.map((name) => ({ name, type: "text/plain", text: files.files.get(name) })));
    expect(filed()[1]!.text).toBe(shown.text);
    expect(logKinds()).toEqual(["log made", "folder made", "file uploaded", "file uploaded"]);

    const next = await preview();
    await ask("send", { previewId: next.previewId });
    expect(filed()).toHaveLength(4);
    expect(google.drive.folders.filter((f) => f.name === REPORTS_FOLDER)).toHaveLength(1);
  });

  it("isn't sent twice when an upload's answer was lost, and is found past a list's first page", async () => {
    const { ask, preview } = build();
    for (const shown of [await preview(), await preview()]) await ask("send", { previewId: shown.previewId });
    const upload = google.drive.upload.bind(google.drive);
    let calls = 0;
    google.drive.upload = async (opts) => {
      const file = await upload(opts);
      if (++calls === 2) throw new Error("The answer was lost");
      return file;
    };
    const shown = await preview();
    expect(await ask<ReportSent>("send", { previewId: shown.previewId })).toMatchObject({
      saved: "mac-only",
      sendAgain: true,
    });

    expect(await ask<ReportSent>("send-again", { reportName: shown.reportName })).toMatchObject({ saved: "drive" });

    expect(filed()).toHaveLength(6);
  });

  it("takes Google's refusal of an ID in use for the earlier try's own folder and files, when no list shows them", async () => {
    const { ask, preview } = build();
    const { upload, createFolder, findFolders } = google.drive;
    google.drive.createFolder = async (...args) => {
      await createFolder.apply(google.drive, args);
      throw new Error("The answer was lost");
    };
    const shown = await preview();
    await ask("send", { previewId: shown.previewId });
    // Each try loses one more answer, and Drive's list shows neither the folder nor what is in it.
    google.drive.createFolder = createFolder;
    const { entries } = google.drive;
    google.drive.entries = () =>
      entries.call(google.drive).filter((f) => f.name !== REPORTS_FOLDER && !f.name.endsWith(".txt"));
    google.drive.upload = async (opts) => {
      await upload.call(google.drive, opts);
      throw new Error("The answer was lost");
    };
    const again = () => ask<ReportSent>("send-again", { reportName: shown.reportName });
    expect((await again()).saved).toBe("mac-only");
    expect((await again()).saved).toBe("mac-only");
    google.drive.upload = upload;

    expect((await again()).saved).toBe("drive");

    expect(filed().map((f) => f.name)).toHaveLength(2);
    expect(await findFolders.call(google.drive, toolFolder, REPORTS_FOLDER)).toHaveLength(1);
  });

  it("never puts a report in a folder that is in the trash, whose ID it still has", async () => {
    const { ask, preview } = build();
    const first = await preview();
    await ask("send", { previewId: first.previewId });
    const trashed = google.drive.folders.find((f) => f.name === REPORTS_FOLDER)!.id;
    google.drive.trash.add(trashed);
    const shown = await preview();

    expect((await ask<ReportSent>("send", { previewId: shown.previewId })).saved).toBe("mac-only");
    expect((await ask<ReportSent>("send-again", { reportName: shown.reportName })).saved).toBe("drive");

    const [folder, ...more] = await google.drive.findFolders(toolFolder, REPORTS_FOLDER);
    expect([folder === trashed, more]).toEqual([false, []]);
    const id = shown.reportName.replace("Problem report ", "");
    expect(await google.drive.listFileNames(folder!)).toEqual([`${id}-error.txt`, `${id}.txt`]);
  });
});
