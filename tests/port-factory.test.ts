// The port factory on the fakes: what a run opens through it, and what it finds there. Synthetic data only.

import { describe, expect, it } from "vitest";
import { FakeAmazon, summaryDownload } from "../src/sandbox/fakes/amazon";
import { FakeAmazonSession } from "../src/sandbox/fakes/amazon-session";
import { FakeClaudeSession } from "../src/sandbox/fakes/claude-session";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import type { SpreadsheetTarget } from "../src/shared/config";
import { AuthError } from "../src/shared/google-errors";
import { realPorts } from "../src/shared/real-ports";
import { TEST_PROGRAM } from "./helpers/program";

const COPY: SpreadsheetTarget = { id: "copy", isProduction: false, label: "test copy copy" };
const PRODUCTION: SpreadsheetTarget = { id: "production", isProduction: true, label: "PRODUCTION" };

describe("fakePorts: the sheets", () => {
  it("opens the same sheet each time for one spreadsheet, and another for a different one", async () => {
    const ports = fakePorts(TEST_PROGRAM);
    await ports.sheet("copy").addTab("(6) June 2026", [[cell("Date")]]);

    const copy = await ports.openSheets(COPY);
    expect((await copy.listTabs()).map((t) => t.title)).toEqual(["(6) June 2026"]);
    expect(await (await ports.openSheets(COPY)).readCells("(6) June 2026")).toEqual([[cell("Date")]]);
    expect(await (await ports.openSheets(PRODUCTION)).listTabs()).toEqual([]);
  });
});

describe("fakePorts: Drive, the merge and the local disk", () => {
  it("uploads the file a merge wrote on the local disk, and downloads it back with the same bytes", async () => {
    const ports = fakePorts(TEST_PROGRAM);
    await ports.disk.writeFile("/local/a.pdf", Uint8Array.of(1, 2));
    await ports.disk.writeFile("/local/b.pdf", Uint8Array.of(3));

    const merged = await ports.mergePdfs(["/local/a.pdf", "/local/b.pdf"], "/local/merged.pdf");
    const drive = await ports.openDrive();
    const folderId = await drive.createFolder(drive.driveId, "(6) June Receipts");
    const file = await drive.upload({
      folderId,
      name: "Merged.pdf",
      localPath: "/local/merged.pdf",
      mimeType: "application/pdf",
    });
    await drive.download(file.id, "/local/back.pdf");

    expect(merged.pages).toBe(2);
    expect(await ports.disk.readFile("/local/back.pdf")).toEqual(Uint8Array.of(1, 2, 3));
    expect((await drive.listFiles(folderId)).map((f) => f.name)).toEqual(["Merged.pdf"]);
    expect(await ports.openDrive()).toBe(drive);
  });
});

describe("fakePorts: Gmail and print", () => {
  it("reads the fake Gmail's labels, changes them, and prints an email to a PDF without a browser", async () => {
    const ports = fakePorts(TEST_PROGRAM);
    ports.gmail.labels.set("To process", ["m1"]);
    ports.gmail.inbox.add("m1");

    const gmail = await ports.openGmail();
    const labelId = (await gmail.labelId("To process"))!;
    expect(await gmail.listMessageIds({ labelId })).toEqual(["m1"]);
    await gmail.modifyLabels("m1", { add: [], remove: ["INBOX"] });
    expect(ports.gmail.inbox.has("m1")).toBe(false);

    const pdf = await ports.printHtml("<p>Order 1</p>");
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(ports.print.calls).toEqual(["<p>Order 1</p>"]);
  });
});

describe("fakePorts: Amazon and the clock", () => {
  it("answers Amazon from a fake with nothing on it, or from the port it is given", async () => {
    const empty = await fakePorts(TEST_PROGRAM).openAmazon();
    expect(await empty.port.collectTransactions({ year: 2026, month: 6, day: 1 })).toEqual([]);
    await empty.close();

    const given = new FakeAmazon();
    given.orders.set("302-0000000-0000001", [summaryDownload("302-0000000-0000001", 1250)]);
    const amazon = await fakePorts(TEST_PROGRAM, { amazon: given }).openAmazon();
    expect(await amazon.port.loadOrderDocuments("302-0000000-0000001")).toEqual([
      summaryDownload("302-0000000-0000001", 1250),
    ]);
  });

  it("answers the Amazon session from a fake with no profile, or from the one it is given", async () => {
    const ports = fakePorts(TEST_PROGRAM);
    expect(ports.amazonSession).toBeInstanceOf(FakeAmazonSession);
    expect(await ports.amazonSession.quietCheck()).toBe("none");

    const given = new FakeAmazonSession({ profile: "persistent" });
    expect(fakePorts(TEST_PROGRAM, { amazonSession: given }).amazonSession).toBe(given);
    expect(await given.quietCheck()).toBe("persistent");
    expect(given.quietChecks).toBe(1);
  });

  it("answers Claude's sign-in check from a fake: not installed, or what the test says", async () => {
    const ports = fakePorts(TEST_PROGRAM);
    expect(await ports.claudeSession.check()).toEqual({ state: "not-installed" });
    ports.claudeSession.answer = { state: "signed-in", account: "admin@example.org" };
    expect(await ports.claudeSession.check()).toEqual({ state: "signed-in", account: "admin@example.org" });
    expect(ports.claudeSession.checks).toBe(2);

    const given = new FakeClaudeSession({ state: "not-signed-in" });
    expect(fakePorts(TEST_PROGRAM, { claudeSession: given }).claudeSession).toBe(given);
    expect(await given.check()).toEqual({ state: "not-signed-in" });
  });

  it("keeps a fixed clock: the one it is given, else the same instant every time", () => {
    const now = new Date("2026-11-02T09:00:00.000Z");
    expect(fakePorts(TEST_PROGRAM, { now }).now()).toEqual(now);
    expect(fakePorts(TEST_PROGRAM).now()).toEqual(fakePorts(TEST_PROGRAM).now());
    expect(fakePorts(TEST_PROGRAM).now().toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });
});

// The real ports: only what needs no real Google class and no live Amazon port.
describe("realPorts", () => {
  it("signs in only when a Google port is opened, so a run that fails earlier never asks for the token", async () => {
    let signIns = 0;
    const ports = realPorts(TEST_PROGRAM, async () => {
      signIns++;
      throw new AuthError("No Google token yet. Run `npm run auth`.");
    });
    expect(ports.now()).toBeInstanceOf(Date);
    expect(signIns).toBe(0);

    await expect(ports.openSheets(COPY)).rejects.toThrow(AuthError);
    await expect(ports.openDrive()).rejects.toThrow(/npm run auth/);
    await expect(ports.openGmail()).rejects.toThrow(AuthError);
    expect(signIns).toBe(1);
  });

  it("answers that Claude Code isn't installed, without a Google sign-in, until the real check is there", async () => {
    const ports = realPorts(TEST_PROGRAM, async () => {
      throw new AuthError("never asked");
    });
    expect(await ports.claudeSession.check()).toEqual({ state: "not-installed" });
  });

  it("gives the CLI's ports no app Amazon profile, so its session refuses without opening a browser (#69)", async () => {
    const ports = realPorts(TEST_PROGRAM, async () => {
      throw new AuthError("never asked");
    });
    await expect(ports.amazonSession.quietCheck()).rejects.toThrow(/no app Amazon profile/);
    await expect(ports.amazonSession.open()).rejects.toThrow(/no app Amazon profile/);
  });
});
