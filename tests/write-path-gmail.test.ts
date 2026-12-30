// The logged Gmail (#52b §2.4): a label change is logged before Gmail makes it, with label names rather than IDs,
// and a label the run makes is a `label` row with no message (Q-E (a)). Reads log nothing. On the fakes; synthetic
// data.

import { describe, expect, it } from "vitest";
import { withLog } from "../src/shared/write-path/run";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { DEMO_PERSON, DEMO_PROGRAM, DEMO_RUN, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";

async function setUp() {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
  const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
  fakes.gmail.labels.set("Receipts", ["18c0123456789abc"]);
  fakes.gmail.labels.set("Processed/Filed", []);
  fakes.gmail.inbox.add("18c0123456789abc");
  const logged = withLog(
    fakes,
    demoContext(tool, { via: "CLI receipts-inbox label-email", why: "Label processed emails" }),
  );
  return { fakes, toolFolder, logged };
}

describe("the logged Gmail", () => {
  it("logs one label row, with the names removed and added and the message ID whole, then changes the labels", async () => {
    const { fakes, toolFolder, logged } = await setUp();
    const gmail = await logged.openGmail();
    const filed = (await gmail.labelId("Processed/Filed"))!;

    await gmail.modifyLabels("18c0123456789abc", { add: [filed], remove: ["INBOX"] });

    const rows = await logRows(fakes, toolFolder);
    expect(rows.map((r) => r.Kind)).toEqual(["log made", "label"]);
    expect(rows[1]).toMatchObject({
      Where: "Gmail",
      What: "18c0123456789abc",
      From: "INBOX",
      To: "Processed/Filed",
      Run: DEMO_RUN,
      Change: `${DEMO_RUN}-1`,
      Masked: "",
    });
    expect(fakes.gmail.inbox.has("18c0123456789abc")).toBe(false);
  });

  it("logs before the labels change, and changes nothing when the log can't be appended to", async () => {
    const { fakes, toolFolder, logged } = await setUp();
    await logged.start();
    fakes.sheet((await fakes.drive.findSpreadsheet(toolFolder, "Log 2026"))!).throwOnBatch = new Error(
      "Sheets is down",
    );
    const gmail = await logged.openGmail();

    await expect(gmail.modifyLabels("18c0123456789abc", { add: [], remove: ["INBOX"] })).rejects.toThrow(
      "Sheets is down",
    );

    expect(fakes.gmail.modified).toEqual([]);
  });

  it("names a label the run made by its name", async () => {
    const { fakes, toolFolder, logged } = await setUp();
    const gmail = await logged.openGmail();
    const unreadable = await gmail.ensureLabel("Needs attention/Unreadable");

    await gmail.modifyLabels("18c0123456789abc", { add: [unreadable], remove: [] });

    const label = (await logRows(fakes, toolFolder)).filter((r) => r.Kind === "label").at(-1)!;
    expect(label.To).toBe("Needs attention/Unreadable");
  });

  it("logs nothing for ensureLabel on a label that exists", async () => {
    const { fakes, toolFolder, logged } = await setUp();

    await (await logged.openGmail()).ensureLabel("Processed/Filed");

    expect(await logRows(fakes, toolFolder)).toEqual([]);
    expect(fakes.gmail.created).toEqual([]);
  });

  it("logs a label it makes as a label row with no message, before making it (Q-E (a))", async () => {
    const { fakes, toolFolder, logged } = await setUp();

    await (await logged.openGmail()).ensureLabel("Needs attention/Unreadable");

    const rows = await logRows(fakes, toolFolder);
    expect(rows.map((r) => r.Kind)).toEqual(["log made", "label"]);
    expect(rows[1]).toMatchObject({
      Where: "Gmail",
      What: "",
      From: "",
      To: "Needs attention/Unreadable",
      Why: "A label this run needs didn't exist yet",
    });
    expect(fakes.gmail.created).toEqual(["Needs attention/Unreadable"]);
  });

  it("logs nothing for reads", async () => {
    const { fakes, toolFolder, logged } = await setUp();
    const gmail = await logged.openGmail();

    await gmail.labelId("Receipts");
    await gmail.listMessageIds({ labelId: "label:Receipts" });
    await gmail.getLabelIds("18c0123456789abc");

    expect(await logRows(fakes, toolFolder)).toEqual([]);
  });
});
