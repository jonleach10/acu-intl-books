import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OAuth2Client } from "google-auth-library";
import { describe, expect, it } from "vitest";
import { AuthError } from "../src/shared/google/auth";
import { realPorts } from "../src/shared/real-ports";
import type { GmailPart } from "../src/tools/receipts-inbox/email";
import { validateManifest, type Manifest } from "../src/tools/receipts-inbox/manifest";
import type { ChangeKeys } from "../src/shared/write-path/changes";
import { emailWhy } from "../src/tools/receipts-inbox/email";
import { pullEmail, targetFoldersFor } from "../src/tools/receipts-inbox/pull-email";
import { startGoogleStandIn } from "./google-stand-in";
import { DEMO_PROGRAM } from "./helpers/log-rows";
import { recordingKeys } from "./helpers/recording-keys";
import { YEAR_FOLDER } from "./amazon-receipts-fakes";
import { FakeGmail, FakeInboxDrive } from "./receipts-inbox-fakes";

/** The two config fields targetFoldersFor reads: YEAR_FOLDER's template, and the test folder "TEST". */
const CONFIG = { yearFolderTemplate: "{year} Demo Finances", testDriveFolder: "TEST" as string | null };

// Synthetic messages only.
const INBOX = [YEAR_FOLDER, "TEST", "Receipts inbox"];
const LABEL = "Demo receipts";
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const md5 = (s: string) => createHash("md5").update(s).digest("hex");

function message(subject: string, parts: GmailPart[]): GmailPart {
  return {
    mimeType: "multipart/mixed",
    headers: [
      { name: "From", value: "Netzmuster <rechnung@netzmuster.example>" },
      { name: "Subject", value: subject },
      { name: "Date", value: "Wed, 26 Aug 2026 08:40:00 +0200" },
    ],
    parts,
  };
}
const withPdf = message("Ihre Rechnung", [
  { mimeType: "text/html", body: { data: b64("<p>see PDF</p>") } },
  { mimeType: "application/pdf", filename: "Rechnung.pdf", body: { attachmentId: "a1" } },
]);
const bodyOnly = message("Ihre Quittung", [{ mimeType: "text/html", body: { data: b64("<p>Betrag 12,00</p>") } }]);

function world(messages: Record<string, GmailPart>) {
  const gmail = new FakeGmail();
  for (const [id, payload] of Object.entries(messages))
    gmail.messages.set(id, { payload, attachments: { a1: "%PDF-attachment" } });
  gmail.labels.set(LABEL, Object.keys(messages));
  const drive = new FakeInboxDrive();
  const inboxId = drive.addPath(INBOX);
  const printed: string[] = [];
  const localDir = mkdtempSync(join(tmpdir(), "pull-email-"));
  const run = (manifest: Manifest = { entries: [] }, over: { dryRun?: boolean; query?: string } = {}) =>
    pullEmail(
      { gmail, drive, print: async (html) => (printed.push(html), Buffer.from("%PDF-printed")), log: () => {} },
      {
        dryRun: over.dryRun ?? false,
        label: over.query ? null : LABEL,
        query: over.query ?? null,
        inboxPaths: [INBOX],
        localDir,
        manifest,
      },
    );
  return { gmail, drive, inboxId, printed, localDir, run };
}

describe("pullEmail", () => {
  it("uploads a PDF attachment to the inbox and lists it in the manifest, unread, with its source", async () => {
    const w = world({ m1: withPdf });
    const result = await w.run();

    expect(w.drive.uploads).toMatchObject([
      {
        folderId: w.inboxId,
        name: "Email 2026-08-26 Netzmuster - Rechnung.pdf",
        mimeType: "application/pdf",
        appProperties: { gmailMessageId: "m1", part: "1" },
      },
    ]);
    const localPath = join(w.localDir, "email-m1-1.pdf");
    expect(readFileSync(localPath, "utf8")).toBe("%PDF-attachment");
    expect(result.manifest.entries).toEqual([
      {
        fileId: "upload1",
        driveName: "Email 2026-08-26 Netzmuster - Rechnung.pdf",
        md5: md5("%PDF-attachment"),
        localPath,
        status: "new",
        read: null,
        source: { gmailMessageId: "m1", part: 1 },
      },
    ]);
    expect(() => validateManifest(result.manifest)).not.toThrow();
    expect(w.printed).toEqual([]);
    expect(result.pulled).toHaveLength(1);
    expect(result.problems).toEqual([]);
  });

  it("writes its local copies through the makeDir and writeFile ports when given them, and not to the disk", async () => {
    const w = world({ m1: withPdf });
    const made: string[] = [];
    const written = new Map<string, string>();
    const localDir = "/sandbox/local/receipts-inbox";
    const result = await pullEmail(
      {
        gmail: w.gmail,
        drive: w.drive,
        print: async () => Buffer.from("%PDF-printed"),
        makeDir: (path) => void made.push(path),
        writeFile: (path, bytes) => void written.set(path, Buffer.from(bytes).toString("utf8")),
        log: () => {},
      },
      { dryRun: false, label: LABEL, query: null, inboxPaths: [INBOX], localDir, manifest: { entries: [] } },
    );
    expect(made).toEqual([localDir]);
    const localPath = join(localDir, "email-m1-1.pdf");
    expect([...written]).toEqual([[localPath, "%PDF-attachment"]]);
    expect(result.manifest.entries[0]).toMatchObject({ localPath, md5: md5("%PDF-attachment") });
  });

  it("prints an email with no PDF, with its sender and date on top", async () => {
    const w = world({ m2: bodyOnly });
    const result = await w.run();
    expect(w.printed).toHaveLength(1);
    expect(w.printed[0]).toContain("Netzmuster &lt;rechnung@netzmuster.example&gt;");
    expect(w.printed[0]).toContain("<p>Betrag 12,00</p>");
    expect(result.manifest.entries[0]).toMatchObject({
      driveName: "Email 2026-08-26 Netzmuster - Ihre Quittung.pdf",
      md5: md5("%PDF-printed"),
    });
  });

  it("skips an email already in the manifest, and takes back a file an earlier pull uploaded but did not list", async () => {
    const w = world({ m1: withPdf, m2: bodyOnly });
    const first = await w.run();
    const second = await w.run(first.manifest);
    expect(w.drive.uploads).toHaveLength(2);
    expect(second.pulled).toEqual([]);
    expect(second.alreadyIn).toBe(2);

    const lost = await w.run({ entries: [] });
    expect(w.drive.uploads).toHaveLength(2);
    expect(lost.manifest.entries.map((e) => e.fileId)).toEqual(["upload1", "upload2"]);
  });

  it("lists what it would pull in a dry run, and fetches, uploads and lists nothing", async () => {
    const w = world({ m1: withPdf, m2: bodyOnly });
    const result = await w.run(undefined, { dryRun: true });
    expect(w.drive.uploads).toEqual([]);
    expect(w.gmail.fetched).toEqual([]);
    expect(w.printed).toEqual([]);
    expect(result.manifest.entries).toEqual([]);
    expect(result.pulled.map((p) => p.driveName)).toEqual([
      "Email 2026-08-26 Netzmuster - Rechnung.pdf",
      "Email 2026-08-26 Netzmuster - Ihre Quittung.pdf",
    ]);
  });

  it("gives a second email with the same name (2), and a third (3), in a live run and a dry run alike", async () => {
    const w = world({ m1: withPdf, m2: withPdf, m3: withPdf });
    const dry = await w.run(undefined, { dryRun: true });
    const names = [
      "Email 2026-08-26 Netzmuster - Rechnung.pdf",
      "Email 2026-08-26 Netzmuster - Rechnung (2).pdf",
      "Email 2026-08-26 Netzmuster - Rechnung (3).pdf",
    ];
    expect(dry.pulled.map((p) => p.driveName)).toEqual(names);

    const live = await w.run();
    expect(w.drive.uploads.map((u) => u.name)).toEqual(names);
    expect(live.manifest.entries.map((e) => e.driveName)).toEqual(names);
  });

  it("gives two attachments of one email with the same name different names", async () => {
    const twice = message("Ihre Rechnung", [
      { mimeType: "application/pdf", filename: "Rechnung.pdf", body: { attachmentId: "a1" } },
      { mimeType: "application/pdf", filename: "Rechnung.pdf", body: { attachmentId: "a1" } },
    ]);
    const w = world({ m1: twice });
    const result = await w.run();
    expect(result.manifest.entries.map((e) => e.driveName)).toEqual([
      "Email 2026-08-26 Netzmuster - Rechnung.pdf",
      "Email 2026-08-26 Netzmuster - Rechnung (2).pdf",
    ]);
  });

  it("avoids names already in the manifest or the inbox folder", async () => {
    const w = world({ m1: withPdf });
    const plain = "Email 2026-08-26 Netzmuster - Rechnung.pdf";
    w.drive.addFile(w.inboxId, plain);
    w.drive.addFile(w.inboxId, "Email 2026-08-26 Netzmuster - Rechnung (2).pdf");
    const held: Manifest = {
      entries: [
        {
          fileId: "x",
          driveName: "Email 2026-08-26 Netzmuster - Rechnung (3).pdf",
          md5: "m",
          localPath: "p",
          status: "new",
          read: null,
        },
      ],
    };
    const result = await w.run(held);
    expect(result.pulled.map((p) => p.driveName)).toEqual(["Email 2026-08-26 Netzmuster - Rechnung (4).pdf"]);
  });

  it("keeps the Drive name of a file an earlier pull uploaded but did not list", async () => {
    const w = world({ m1: withPdf });
    await w.run();
    const lost = await w.run({ entries: [] });
    expect(w.drive.uploads).toHaveLength(1);
    expect(lost.manifest.entries.map((e) => e.driveName)).toEqual(["Email 2026-08-26 Netzmuster - Rechnung.pdf"]);
  });

  it("searches with a Gmail query instead of the label", async () => {
    const w = world({ m1: withPdf });
    w.gmail.labels.clear();
    w.gmail.queries.set("from:netzmuster", ["m1"]);
    const result = await w.run(undefined, { query: "from:netzmuster" });
    expect(result.pulled.map((p) => p.messageId)).toEqual(["m1"]);
  });

  it("reports a message that fails and goes on with the rest", async () => {
    const w = world({ m1: withPdf, m2: bodyOnly });
    w.gmail.failMessage = "m1";
    const result = await w.run();
    expect(result.problems).toEqual([expect.stringMatching(/m1.*Gmail is down/)]);
    expect(result.pulled.map((p) => p.messageId)).toEqual(["m2"]);
  });

  it("stops on a missing label, and lets a sign-in error through", async () => {
    const w = world({ m1: withPdf });
    w.gmail.labels.clear();
    await expect(w.run()).rejects.toThrow(/No Gmail label "Demo receipts"/);

    const v = world({ m1: withPdf });
    v.gmail.listError = new AuthError("Run `npm run auth` again to add Gmail (read only).");
    await expect(v.run()).rejects.toBeInstanceOf(AuthError);
  });
});

// #59 PR A2: before uploading, an email's documents are looked for in every folder of the target (one drive-wide
// query per new email), not only in the inbox. The test target is the TEST folder; production's is the year folder,
// leaving out TEST.
describe("pullEmail: an earlier upload anywhere in the target's folders", () => {
  const MONTH = "(8) August 2026 Receipts";
  const TEST_ROOT = [YEAR_FOLDER, "TEST"];
  const PROD_INBOX = [YEAR_FOLDER, "Receipts inbox"];
  const testTarget = { root: TEST_ROOT, notTarget: [] };
  const prodTarget = { root: [YEAR_FOLDER], notTarget: [TEST_ROOT] };
  const twoPdfs = message("Zwei Rechnungen", [
    { mimeType: "application/pdf", filename: "Rechnung 1.pdf", body: { attachmentId: "a1" } },
    { mimeType: "application/pdf", filename: "Rechnung 2.pdf", body: { attachmentId: "a1" } },
  ]);

  function lookup(messages: Record<string, GmailPart>, inboxPath: string[] = INBOX) {
    const w = world(messages);
    w.drive.addPath(inboxPath);
    const queries: string[] = [];
    const find = w.drive.findAnywhereByAppProperty.bind(w.drive);
    w.drive.findAnywhereByAppProperty = async (key, value) => (queries.push(`${key}=${value}`), find(key, value));
    const filed = (path: string[], id: string, part = 1) =>
      w.drive.addFile(w.drive.addPath(path), `Filed ${id}-${part}.pdf`, { gmailMessageId: id, part: String(part) });
    const run = (
      targetFolders: { root: string[]; notTarget: string[][] } | undefined,
      over: { dryRun?: boolean; manifest?: Manifest } = {},
    ) =>
      pullEmail(
        { gmail: w.gmail, drive: w.drive, print: async () => Buffer.from("%PDF-printed"), log: () => {} },
        {
          dryRun: over.dryRun ?? false,
          label: LABEL,
          query: null,
          inboxPaths: [inboxPath],
          localDir: w.localDir,
          manifest: over.manifest ?? { entries: [] },
          ...(targetFolders ? { targetFolders: [targetFolders] } : {}),
        },
      );
    return { ...w, queries, filed, run };
  }

  it("doesn't upload again an email whose document sits in one of the test target's month folders, and counts it as already in", async () => {
    const w = lookup({ m1: withPdf, m2: bodyOnly });
    w.filed([...TEST_ROOT, MONTH], "m1");
    for (const dryRun of [true, false]) {
      const result = await w.run(testTarget, { dryRun });
      expect(result.pulled.map((p) => p.messageId)).toEqual(["m2"]);
      expect(result.alreadyIn).toBe(1);
      expect(result.problems).toEqual([]);
    }
    expect(w.drive.uploads.map((u) => u.appProperties?.gmailMessageId)).toEqual(["m2"]);
  });

  it("doesn't upload again a document in a folder deeper in the target, beside the inbox", async () => {
    const w = lookup({ m1: withPdf });
    w.filed([...TEST_ROOT, "Receipts inbox", "Personal cards"], "m1");
    const result = await w.run(testTarget);
    expect(w.drive.uploads).toEqual([]);
    expect(result.manifest.entries).toEqual([]);
    expect(result.alreadyIn).toBe(1);
  });

  it("uploads an email whose document sits only in the other target's folder: production's, from the test target", async () => {
    const w = lookup({ m1: withPdf });
    w.filed([YEAR_FOLDER, MONTH], "m1");
    const result = await w.run(testTarget);
    expect(w.drive.uploads.map((u) => u.appProperties?.gmailMessageId)).toEqual(["m1"]);
    expect(result.alreadyIn).toBe(0);
  });

  it("on production, skips a document in its own Duplicates and uploads one only in the test folder", async () => {
    const w = lookup({ m1: withPdf, m2: bodyOnly }, PROD_INBOX);
    w.filed([YEAR_FOLDER, "Duplicates"], "m1");
    w.filed([...TEST_ROOT, MONTH], "m2");
    const result = await w.run(prodTarget);
    expect(w.drive.uploads.map((u) => u.appProperties?.gmailMessageId)).toEqual(["m2"]);
    expect(result.alreadyIn).toBe(1);
  });

  it("uploads only the documents of an email not found elsewhere, and the email counts as pulled", async () => {
    const w = lookup({ m1: twoPdfs });
    w.filed([...TEST_ROOT, MONTH], "m1", 1);
    const result = await w.run(testTarget);
    expect(w.drive.uploads.map((u) => u.appProperties)).toEqual([{ gmailMessageId: "m1", part: "2" }]);
    expect(result.pulled.map((p) => p.part)).toEqual([2]);
    expect(result.manifest.entries.map((e) => e.source)).toEqual([{ gmailMessageId: "m1", part: 2 }]);
    expect(result.alreadyIn).toBe(0);
  });

  it("still takes back a file in the inbox an earlier pull uploaded but did not list", async () => {
    const w = lookup({ m1: withPdf });
    const lost = w.filed(INBOX, "m1");
    const result = await w.run(testTarget);
    expect(w.drive.uploads).toEqual([]);
    expect(result.manifest.entries.map((e) => e.fileId)).toEqual([lost.id]);
    expect(result.pulled).toHaveLength(1);
  });

  it("asks Drive once per new email, never for one the manifest holds", async () => {
    const w = lookup({ m1: withPdf, m2: bodyOnly });
    const first = await w.run(testTarget);
    expect(w.queries).toEqual(["gmailMessageId=m1", "gmailMessageId=m2"]);
    await w.run(testTarget, { manifest: first.manifest });
    expect(w.queries).toHaveLength(2);
  });

  it("without the target's folders looks in the inbox only, as before, and asks Drive nothing drive-wide", async () => {
    const w = lookup({ m1: withPdf });
    w.filed([...TEST_ROOT, MONTH], "m1");
    await w.run(undefined);
    expect(w.queries).toEqual([]);
    expect(w.drive.uploads).toHaveLength(1);
  });

  it("with the CLI's folders for the test target, skips a document the test copy already filed", async () => {
    const w = lookup({ m1: withPdf, m2: bodyOnly });
    w.filed([...TEST_ROOT, MONTH], "m1");
    const result = await w.run(targetFoldersFor(CONFIG, { testFolder: "TEST", isProduction: false, label: "t" }, 2026));
    expect(w.drive.uploads.map((u) => u.appProperties?.gmailMessageId)).toEqual(["m2"]);
    expect(result.alreadyIn).toBe(1);
  });
});

describe("targetFoldersFor (the folders the CLI and the sandbox pass)", () => {
  const TEST_TARGET = { testFolder: "TEST", isProduction: false, label: "test folder TEST" };
  const PRODUCTION = { testFolder: null, isProduction: true, label: "PRODUCTION" };

  it("is the test folder in the year folder for the test copy, with nothing left out", () => {
    expect(targetFoldersFor(CONFIG, TEST_TARGET, 2026)).toEqual({ root: [YEAR_FOLDER, "TEST"], notTarget: [] });
  });

  it("is the year folder for production, less the test folder in it", () => {
    expect(targetFoldersFor(CONFIG, PRODUCTION, 2026)).toEqual({
      root: [YEAR_FOLDER],
      notTarget: [[YEAR_FOLDER, "TEST"]],
    });
  });

  it("leaves nothing out for production when the config names no test folder", () => {
    expect(targetFoldersFor({ ...CONFIG, testDriveFolder: null }, PRODUCTION, 2026)).toEqual({
      root: [YEAR_FOLDER],
      notTarget: [],
    });
  });

  it("names the year asked for", () => {
    expect(targetFoldersFor(CONFIG, TEST_TARGET, 2027).root[0]).toBe(YEAR_FOLDER.replace("2026", "2027"));
  });
});

// #52b §2.10: an email's documents are one Change, with the sender and the day as its Why.
describe("pullEmail: what it tells the log", () => {
  const twoPdfs = message("Zwei Rechnungen", [
    { mimeType: "application/pdf", filename: "Rechnung 1.pdf", body: { attachmentId: "a1" } },
    { mimeType: "application/pdf", filename: "Rechnung 2.pdf", body: { attachmentId: "a1" } },
  ]);

  const pullWith = (w: ReturnType<typeof world>, keys: ChangeKeys, dryRun = false) =>
    pullEmail(
      { gmail: w.gmail, drive: w.drive, print: async () => Buffer.from("%PDF-printed"), log: () => {}, keys },
      { dryRun, label: LABEL, query: null, inboxPaths: [INBOX], localDir: w.localDir, manifest: { entries: [] } },
    );

  it("uploads every document of one email under the email's key", async () => {
    const w = world({ m1: twoPdfs, m2: bodyOnly });
    const { events, keys } = recordingKeys();
    const upload = w.drive.upload.bind(w.drive);
    w.drive.upload = async (o) => (events.push(`upload ${o.name}`), upload(o));
    await pullWith(w, keys);
    expect(events).toEqual([
      `under email:m1 "From email: Netzmuster, 26.08.2026"`,
      "upload Email 2026-08-26 Netzmuster - Rechnung 1.pdf",
      "end email:m1",
      `under email:m1 "From email: Netzmuster, 26.08.2026"`,
      "upload Email 2026-08-26 Netzmuster - Rechnung 2.pdf",
      "end email:m1",
      `under email:m2 "From email: Netzmuster, 26.08.2026"`,
      "upload Email 2026-08-26 Netzmuster - Ihre Quittung.pdf",
      "end email:m2",
    ]);
  });

  it("a dry run opens no key", async () => {
    const w = world({ m1: withPdf });
    const { events, keys } = recordingKeys();
    await pullWith(w, keys, true);
    expect(events).toEqual([]);
  });
});

describe("emailWhy", () => {
  it("names the sender without the address, and the day as DD.MM.YYYY", () => {
    expect(
      emailWhy({ from: '"Café Muster" <info@cafe.example>', date: { year: 2026, month: 3, day: 5 }, dateText: "" }),
    ).toBe("From email: Café Muster, 05.03.2026");
  });

  it("keeps the Date header as written when it can't be read", () => {
    expect(emailWhy({ from: "billing@shop.example", date: null, dateText: "gestern" })).toBe(
      "From email: billing@shop.example, gestern",
    );
  });
});

describe("pullEmail with uploadOnly, as the app's run gives it", () => {
  const MONTH = [YEAR_FOLDER, "TEST", "(8) August 2026 Receipts"];
  const pdf = (filename: string, attachmentId: string): GmailPart => ({
    mimeType: "application/pdf",
    filename,
    body: { attachmentId },
  });
  const twoPdfs = message("Zwei Rechnungen", [pdf("Rechnung 1.pdf", "a1"), pdf("Rechnung 2.pdf", "a2")]);

  function uploading(messages: Record<string, GmailPart>) {
    const w = world(messages);
    for (const m of w.gmail.messages.values()) m.attachments = { a1: "%PDF-one", a2: "%PDF-two" };
    const onDisk: string[] = [];
    const run = (over: { dryRun?: boolean; shouldStop?: () => boolean } = {}) =>
      pullEmail(
        {
          gmail: w.gmail,
          drive: w.drive,
          print: async (html) => (w.printed.push(html), Buffer.from("%PDF-printed")),
          makeDir: (path) => void onDisk.push(path),
          writeFile: (path) => void onDisk.push(path),
          log: () => {},
          ...(over.shouldStop ? { shouldStop: over.shouldStop } : {}),
        },
        {
          dryRun: over.dryRun ?? false,
          label: LABEL,
          query: null,
          inboxPaths: [INBOX],
          localDir: "/nowhere",
          manifest: { entries: [] },
          targetFolders: [{ root: [YEAR_FOLDER, "TEST"], notTarget: [] }],
          uploadOnly: true,
        },
      );
    const there = (path: string[], id: string, part: number) =>
      w.drive.addFile(w.drive.addPath(path), `There ${id}-${part}.pdf`, { gmailMessageId: id, part: String(part) });
    const uploaded = () => w.drive.uploads.map((u) => `${u.appProperties?.gmailMessageId}/${u.appProperties?.part}`);
    return { ...w, onDisk, run, there, uploaded };
  }

  it("uploads from memory, writes nothing to the Mac and gives the manifest back as it was", async () => {
    const w = uploading({ m1: twoPdfs, m2: bodyOnly });
    const result = await w.run();
    expect(w.uploaded()).toEqual(["m1/1", "m1/2", "m2/1"]);
    expect(w.drive.uploads.map((u) => Buffer.from(u.bytes!).toString())).toEqual([
      "%PDF-one",
      "%PDF-two",
      "%PDF-printed",
    ]);
    expect(w.drive.uploads.every((u) => u.localPath === undefined)).toBe(true);
    expect(w.onDisk).toEqual([]);
    expect(result).toMatchObject({ manifest: { entries: [] }, alreadyIn: 0, problems: [], unfinished: [] });
    expect(result.pulled).toHaveLength(3);
  });

  it("leaves what is in an inbox already: no download, no print, and the emails count as already in", async () => {
    const w = uploading({ m1: twoPdfs, m2: bodyOnly });
    await w.run();
    w.gmail.fetched.length = 0;
    w.printed.length = 0;
    for (const dryRun of [true, false]) {
      expect(await w.run({ dryRun })).toMatchObject({ pulled: [], alreadyIn: 2, problems: [], unfinished: [] });
    }
    expect(w.drive.uploads).toHaveLength(3);
    expect(w.gmail.fetched).toEqual([]);
    expect(w.printed).toEqual([]);
  });

  it.each([
    ["first", "the inbox", 2, INBOX],
    ["second", "the inbox", 1, INBOX],
    ["first", "a month folder", 2, MONTH],
    ["second", "a month folder", 1, MONTH],
  ])("uploads the %s PDF of an email when only the other is there, in %s", async (_, _where, held, path) => {
    const w = uploading({ m1: twoPdfs });
    w.there(path, "m1", held);
    const missing = held === 1 ? 2 : 1;
    const result = await w.run();
    expect(w.uploaded()).toEqual([`m1/${missing}`]);
    expect(w.gmail.fetched).toEqual([`m1/a${missing}`]);
    expect(result.pulled.map((p) => p.part)).toEqual([missing]);
    expect(result).toMatchObject({ alreadyIn: 0, unfinished: [] });
  });

  it("finishes an email whose second upload failed, and one whose upload landed with its answer lost", async () => {
    const w = uploading({ m1: twoPdfs, m2: bodyOnly });
    const upload = w.drive.upload.bind(w.drive);
    let n = 0;
    w.drive.upload = async (o) => {
      n++;
      if (n === 2) throw new Error("Drive is down");
      const file = await upload(o);
      if (n === 3) throw new Error("The answer was lost");
      return file;
    };
    const first = await w.run();
    expect(first.unfinished).toEqual(["m1", "m2"]);
    expect(first.problems).toHaveLength(2);
    expect(w.uploaded()).toEqual(["m1/1", "m2/1"]);
    // The one that is up counts, though its email isn't whole.
    expect(first.pulled.map((p) => `${p.messageId}/${p.part}`)).toEqual(["m1/1"]);

    const second = await w.run();
    expect(second).toMatchObject({ unfinished: [], problems: [], alreadyIn: 1 });
    expect(w.uploaded()).toEqual(["m1/1", "m2/1", "m1/2"]);
  });

  it("gives no file the name of one that went up from an email that then failed", async () => {
    const w = uploading({ m1: twoPdfs, m2: twoPdfs });
    w.gmail.messages.get("m1")!.attachments.a2 = "";
    await w.run();
    expect(w.drive.uploads.map((u) => u.name)).toEqual([
      "Email 2026-08-26 Netzmuster - Rechnung 1.pdf",
      "Email 2026-08-26 Netzmuster - Rechnung 1 (2).pdf",
      "Email 2026-08-26 Netzmuster - Rechnung 2.pdf",
    ]);
  });

  it("doesn't upload an attachment Gmail gives back empty, and the next run tries again", async () => {
    const w = uploading({ m1: twoPdfs });
    w.gmail.messages.get("m1")!.attachments.a2 = "";
    const first = await w.run();
    expect(w.uploaded()).toEqual(["m1/1"]);
    expect(first).toMatchObject({ unfinished: ["m1"], problems: [expect.stringContaining("m1")] });

    w.gmail.messages.get("m1")!.attachments.a2 = "%PDF-two";
    expect((await w.run()).unfinished).toEqual([]);
    expect(w.uploaded()).toEqual(["m1/1", "m1/2"]);
  });

  it("told to stop, finishes the email it began and names the others as unfinished", async () => {
    const w = uploading({ m1: twoPdfs, m2: twoPdfs, m3: bodyOnly });
    let asked = 0;
    const result = await w.run({ shouldStop: () => ++asked > 1 });
    expect(w.uploaded()).toEqual(["m1/1", "m1/2"]);
    expect(result.unfinished).toEqual(["m2", "m3"]);

    expect((await w.run()).unfinished).toEqual([]);
    expect(w.uploaded()).toEqual(["m1/1", "m1/2", "m2/1", "m2/2", "m3/1"]);
  });

  it("names no email as unfinished in a dry run, one that can't be read included", async () => {
    const w = uploading({ m1: twoPdfs, m2: bodyOnly });
    w.gmail.failMessage = "m1";
    const result = await w.run({ dryRun: true });
    expect(result.problems).toHaveLength(1);
    expect(result.unfinished).toEqual([]);
    expect(w.uploaded()).toEqual([]);
  });

  it("reaches Drive byte for byte through the real wrappers, with its two tags", async () => {
    const google = await startGoogleStandIn({ driveName: DEMO_PROGRAM.sharedDriveName });
    try {
      const bytes = Uint8Array.from([...Buffer.from("%PDF-1.7\n"), ...Array(256).keys(), 13, 10]);
      google.gmail.messages.set("m1", { payload: withPdf, attachments: { a1: bytes } });
      google.gmail.labels.set(LABEL, ["m1"]);
      google.drive.addPath(INBOX);
      const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
      auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });
      const ports = realPorts(DEMO_PROGRAM, async () => auth, { google: google.target });
      const result = await pullEmail(
        {
          gmail: await ports.openGmail(),
          drive: await ports.openDrive(),
          print: async () => Buffer.from("%PDF-printed"),
          log: () => {},
        },
        {
          dryRun: false,
          label: LABEL,
          query: null,
          inboxPaths: [INBOX],
          localDir: "/nowhere",
          manifest: { entries: [] },
          uploadOnly: true,
        },
      );
      expect(result).toMatchObject({ problems: [], unfinished: [] });
      const [file] = google.drive.files.filter((f) => f.appProperties.gmailMessageId === "m1");
      expect(file!.appProperties).toEqual({ gmailMessageId: "m1", part: "1" });
      expect(Buffer.from(google.drive.bytes.get(file!.id)!)).toEqual(Buffer.from(bytes));
      expect(google.refused).toEqual([]);
    } finally {
      await google.stop();
    }
  });
});

describe("pullEmail: the emails it didn't get to the end of", () => {
  it("names one that failed without uploadOnly too", async () => {
    const w = world({ m1: withPdf, m2: withPdf, m3: bodyOnly });
    w.gmail.failMessage = "m1";
    expect((await w.run()).unfinished).toEqual(["m1"]);
  });
});
