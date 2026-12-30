import { describe, expect, it } from "vitest";
import { AuthError } from "../src/shared/google-errors";
import type { Manifest, ManifestEntry } from "../src/tools/receipts-inbox/manifest";
import {
  DISCARDED_LABEL,
  FILED_LABEL,
  INBOX_LABEL,
  type LabelEmailGmail,
  PERSONAL_LABEL,
  planLabels,
  runLabelEmail,
  TO_PROCESS_LABEL,
  UNREAD_LABEL,
  UNREADABLE_LABEL,
} from "../src/tools/receipts-inbox/label-email";
import { buildLabelEmailReport } from "../src/tools/receipts-inbox/report";
import { LABEL_MADE_WHY } from "../src/shared/write-path/gmail";
import { withLog } from "../src/shared/write-path/run";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { DEMO_PERSON, DEMO_PROGRAM, DEMO_RUN, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";
import { recordingKeys } from "./helpers/recording-keys";

// Synthetic data only.
function entry(n: number, messageId: string | null, over: Partial<ManifestEntry> = {}): ManifestEntry {
  return {
    fileId: `f${n}`,
    driveName: `Scan ${n}.pdf`,
    md5: `md5-${n}`,
    localPath: `downloads/receipts-inbox/f${n}.pdf`,
    status: "new",
    read: null,
    ...(messageId ? { source: { gmailMessageId: messageId, part: n } } : {}),
    ...over,
  };
}
const filed = (): Partial<ManifestEntry> => ({ status: "filed", filed: { tab: "(6) June 2026", row: 3, name: "Kaufmuster_€25.60_07.06.2026.pdf" } });
const discarded = (): Partial<ManifestEntry> => ({ discarded: "newsletter" });
const manifestOf = (...entries: ManifestEntry[]): Manifest => ({ entries });
const current = (obj: Record<string, string[]>): Map<string, Set<string>> => new Map(Object.entries(obj).map(([k, v]) => [k, new Set(v)]));

describe("planLabels", () => {
  it("gives Processed/Filed and removes To process when every document is filed", () => {
    const plan = planLabels(manifestOf(entry(1, "m1", filed()), entry(2, "m1", filed())), current({ m1: [TO_PROCESS_LABEL] }));
    expect(plan).toEqual([{ messageId: "m1", state: "labelled", target: FILED_LABEL, add: [FILED_LABEL], remove: [TO_PROCESS_LABEL], filed: 2, discarded: 0, open: [], unreadable: [] }]);
  });

  it("gives Processed/Discarded when every document was discarded or is a duplicate", () => {
    const plan = planLabels(manifestOf(entry(1, "m1", discarded()), entry(2, "m1", { duplicateOf: "Scan 1.pdf" })), current({ m1: [TO_PROCESS_LABEL] }));
    expect(plan[0]).toMatchObject({ state: "labelled", target: DISCARDED_LABEL, add: [DISCARDED_LABEL], remove: [TO_PROCESS_LABEL], filed: 0, discarded: 2 });
  });

  it("gives Processed/Filed when the documents are copies of receipts already on the sheet", () => {
    const plan = planLabels(manifestOf(entry(1, "m1", { onSheet: { tab: "(6) June 2026", row: 3 } })), current({ m1: ["Demo receipts", INBOX_LABEL] }));
    expect(plan[0]).toMatchObject({ state: "labelled", target: FILED_LABEL, add: [FILED_LABEL], remove: [INBOX_LABEL], filed: 1, discarded: 0 });
  });

  it("gives Processed/Personal card to an email paid with a personal card, out of the Inbox and marked read", () => {
    const plan = planLabels(manifestOf(entry(1, "m1", { personalCard: "1111" }), entry(2, "m1", discarded())), current({ m1: ["Demo receipts", INBOX_LABEL, UNREAD_LABEL] }));
    expect(plan[0]).toMatchObject({ state: "labelled", target: PERSONAL_LABEL, add: [PERSONAL_LABEL], remove: [INBOX_LABEL, UNREAD_LABEL], filed: 0, discarded: 2 });
  });

  it("gives Processed/Filed when a personal-card email also has a filed document, and leaves it unread", () => {
    const plan = planLabels(manifestOf(entry(1, "m1", { personalCard: "1111" }), entry(2, "m1", filed())), current({ m1: [INBOX_LABEL, UNREAD_LABEL] }));
    expect(plan[0]).toMatchObject({ state: "labelled", target: FILED_LABEL, add: [FILED_LABEL], remove: [INBOX_LABEL] });
  });

  it("gives Processed/Filed for a mix of filed and discarded documents", () => {
    const plan = planLabels(manifestOf(entry(1, "m1", filed()), entry(2, "m1", discarded())), current({ m1: [TO_PROCESS_LABEL] }));
    expect(plan[0]).toMatchObject({ state: "labelled", target: FILED_LABEL, filed: 1, discarded: 1 });
  });

  it("leaves an email alone, and lists what is open, while any document is undecided", () => {
    const plan = planLabels(manifestOf(entry(1, "m1", filed()), entry(2, "m1")), current({ m1: [TO_PROCESS_LABEL] }));
    expect(plan).toEqual([{ messageId: "m1", state: "open", target: null, add: [], remove: [], filed: 1, discarded: 0, open: ["Scan 2.pdf"], unreadable: [] }]);
  });

  it("skips an email that already has the right labels", () => {
    const plan = planLabels(manifestOf(entry(1, "m1", filed())), current({ m1: [FILED_LABEL] }));
    expect(plan[0]).toMatchObject({ state: "skipped", add: [], remove: [] });
  });

  it("only removes To process when the Processed label is already there, and swaps a wrong Processed label", () => {
    const plan = planLabels(manifestOf(entry(1, "m1", filed()), entry(2, "m2", filed())), current({ m1: [FILED_LABEL, TO_PROCESS_LABEL], m2: [DISCARDED_LABEL] }));
    expect(plan[0]).toMatchObject({ state: "labelled", add: [], remove: [TO_PROCESS_LABEL] });
    expect(plan[1]).toMatchObject({ state: "labelled", add: [FILED_LABEL], remove: [DISCARDED_LABEL] });
  });

  it("ignores entries that did not come from an email, and groups by message in manifest order", () => {
    const plan = planLabels(manifestOf(entry(1, null, filed()), entry(2, "m2", filed()), entry(3, "m1", filed()), entry(4, "m2", filed())), current({}));
    expect(plan.map((p) => [p.messageId, p.filed])).toEqual([["m2", 2], ["m1", 1]]);
  });

  it("moves a decided email out of the Inbox as it swaps To process for the Processed label", () => {
    const plan = planLabels(manifestOf(entry(1, "m1", filed())), current({ m1: [TO_PROCESS_LABEL, INBOX_LABEL] }));
    expect(plan[0]).toMatchObject({ state: "labelled", add: [FILED_LABEL], remove: [TO_PROCESS_LABEL, INBOX_LABEL] });
  });

  it("moves an email that already has its Processed label out of the Inbox", () => {
    const plan = planLabels(manifestOf(entry(1, "m1", discarded())), current({ m1: [DISCARDED_LABEL, INBOX_LABEL] }));
    expect(plan[0]).toMatchObject({ state: "labelled", target: DISCARDED_LABEL, add: [], remove: [INBOX_LABEL] });
  });

  it("leaves an email in the Inbox while any document is undecided", () => {
    const plan = planLabels(manifestOf(entry(1, "m1")), current({ m1: [TO_PROCESS_LABEL, INBOX_LABEL] }));
    expect(plan[0]).toMatchObject({ state: "open", add: [], remove: [] });
  });

  it("sets an email with an unreadable document aside under Needs attention/Unreadable, out of the Inbox", () => {
    const plan = planLabels(manifestOf(entry(1, "m1", { read: { unreadable: "blurred" } }), entry(2, "m1")), current({ m1: ["Demo receipts", INBOX_LABEL] }));
    expect(plan).toEqual([
      { messageId: "m1", state: "set-aside", target: null, add: [UNREADABLE_LABEL], remove: [INBOX_LABEL], filed: 0, discarded: 0, open: ["Scan 1.pdf", "Scan 2.pdf"], unreadable: ["Scan 1.pdf"] },
    ]);
  });

  it("leaves an email that is already set aside alone, and takes the label off once nothing is unreadable", () => {
    const plan = planLabels(
      manifestOf(entry(1, "m1", { read: { unreadable: "blurred" } }), entry(2, "m2")),
      current({ m1: [UNREADABLE_LABEL], m2: [UNREADABLE_LABEL] }),
    );
    expect(plan[0]).toMatchObject({ state: "open", add: [], remove: [] });
    expect(plan[1]).toMatchObject({ state: "open", add: [], remove: [UNREADABLE_LABEL] });
  });

  it("takes Needs attention/Unreadable off when a set-aside email is decided", () => {
    const plan = planLabels(manifestOf(entry(1, "m1", filed())), current({ m1: [UNREADABLE_LABEL, TO_PROCESS_LABEL] }));
    expect(plan[0]).toMatchObject({ state: "labelled", add: [FILED_LABEL], remove: [TO_PROCESS_LABEL, UNREADABLE_LABEL] });
  });

  it("moves a Processed email that is not in the manifest out of the Inbox, and leaves every other such email alone", () => {
    const plan = planLabels(manifestOf(), current({ x1: [DISCARDED_LABEL, INBOX_LABEL], x2: [FILED_LABEL], x3: [TO_PROCESS_LABEL, INBOX_LABEL] }));
    expect(plan).toEqual([{ messageId: "x1", state: "labelled", target: DISCARDED_LABEL, add: [], remove: [INBOX_LABEL], filed: 0, discarded: 0, open: [], unreadable: [] }]);
  });
});

/** A fake Gmail: label names to ids, and each message's label ids ("INBOX" for the Inbox). Records what is created, changed and read one by one. */
function fakeGmail(labels: Record<string, string>, messages: Record<string, string[]>) {
  const created: string[] = [];
  const modified: { messageId: string; add: string[]; remove: string[] }[] = [];
  const read: string[] = [];
  const ids = new Map(Object.entries(labels));
  const gmail: LabelEmailGmail = {
    labelId: async (name) => ids.get(name) ?? null,
    listMessageIds: async ({ labelId, query }) =>
      Object.entries(messages)
        .filter(([, l]) => labelId !== undefined && l.includes(labelId) && (query !== "in:inbox" || l.includes("INBOX")) && (query !== "is:unread" || l.includes("UNREAD")))
        .map(([id]) => id),
    getLabelIds: async (messageId) => {
      read.push(messageId);
      return messages[messageId] ?? [];
    },
    ensureLabel: async (name) => {
      if (!ids.has(name)) {
        ids.set(name, `id-${name}`);
        created.push(name);
      }
      return ids.get(name)!;
    },
    modifyLabels: async (messageId, change) => void modified.push({ messageId, ...change }),
  };
  return { gmail, created, modified, read };
}

const base = { "To process": "L1" };

describe("runLabelEmail", () => {
  it("labels decided emails and leaves undecided ones", async () => {
    const f = fakeGmail(base, { m1: ["L1"], m2: ["L1"], m3: ["L1"] });
    const manifest = manifestOf(entry(1, "m1", filed()), entry(2, "m2", discarded()), entry(3, "m3"));
    const result = await runLabelEmail({ gmail: f.gmail, log: () => {} }, { dryRun: false, manifest });
    expect(f.modified).toEqual([
      { messageId: "m1", add: ["id-Processed/Filed"], remove: ["L1"] },
      { messageId: "m2", add: ["id-Processed/Discarded"], remove: ["L1"] },
    ]);
    expect(result.emails.map((e) => e.state)).toEqual(["labelled", "labelled", "open"]);
  });

  it("creates a missing label once, however many emails need it", async () => {
    const f = fakeGmail(base, { m1: ["L1"], m2: ["L1"] });
    await runLabelEmail({ gmail: f.gmail, log: () => {} }, { dryRun: false, manifest: manifestOf(entry(1, "m1", filed()), entry(2, "m2", filed())) });
    expect(f.created).toEqual(["Processed/Filed"]);
    expect(f.modified).toHaveLength(2);
  });

  it("does not create the label for an email that is left alone", async () => {
    const f = fakeGmail(base, { m1: ["L1"] });
    await runLabelEmail({ gmail: f.gmail, log: () => {} }, { dryRun: false, manifest: manifestOf(entry(1, "m1")) });
    expect(f.created).toEqual([]);
    expect(f.modified).toEqual([]);
  });

  it("skips an email that is already labelled, so a second run changes nothing", async () => {
    const f = fakeGmail({ ...base, "Processed/Filed": "L2" }, { m1: ["L2"] });
    const result = await runLabelEmail({ gmail: f.gmail, log: () => {} }, { dryRun: false, manifest: manifestOf(entry(1, "m1", filed())) });
    expect(f.modified).toEqual([]);
    expect(f.created).toEqual([]);
    expect(result.emails[0]!.state).toBe("skipped");
  });

  it("changes nothing in a dry run, creates no label, and says what it would do in plain words", async () => {
    const f = fakeGmail(base, { m1: ["L1"], m2: ["L1"] });
    const lines: string[] = [];
    const result = await runLabelEmail({ gmail: f.gmail, log: (l) => lines.push(l) }, { dryRun: true, manifest: manifestOf(entry(1, "m1", filed()), entry(2, "m2")) });
    expect(f.created).toEqual([]);
    expect(f.modified).toEqual([]);
    expect(result.dryRun).toBe(true);
    expect(lines).toEqual([
      "m1: would add Processed/Filed and remove To process (1 filed, 0 discarded)",
      "m2: left alone, still open: Scan 2.pdf",
    ]);
  });

  it("moves processed emails out of the Inbox, including ones labelled before, and skips those already out", async () => {
    const f = fakeGmail({ ...base, "Processed/Filed": "L2" }, { m1: ["L1", "INBOX"], m2: ["L2", "INBOX"], m3: ["L2"] });
    const manifest = manifestOf(entry(1, "m1", filed()), entry(2, "m2", filed()), entry(3, "m3", filed()));
    const result = await runLabelEmail({ gmail: f.gmail, log: () => {} }, { dryRun: false, manifest });
    expect(f.modified).toEqual([
      { messageId: "m1", add: ["L2"], remove: ["L1", "INBOX"] },
      { messageId: "m2", add: [], remove: ["INBOX"] },
    ]);
    expect(result.emails.map((e) => e.state)).toEqual(["labelled", "labelled", "skipped"]);
  });

  it("says in a dry run that it would move a Processed email that is not in the manifest out of the Inbox", async () => {
    const f = fakeGmail({ ...base, "Processed/Discarded": "L3" }, { x1: ["L3", "INBOX"] });
    const lines: string[] = [];
    await runLabelEmail({ gmail: f.gmail, log: (l) => lines.push(l) }, { dryRun: true, manifest: manifestOf() });
    expect(f.modified).toEqual([]);
    expect(lines).toEqual(["x1: would remove INBOX (labelled Processed/Discarded before, not in the manifest)"]);
  });

  it("reads the labels of a decided email that has none of the three, and moves it out of the Inbox in the same run", async () => {
    const f = fakeGmail(base, { q1: ["INBOX"], q2: [], q3: ["INBOX"], m1: ["L1", "INBOX"] });
    const manifest = manifestOf(entry(1, "q1", filed()), entry(2, "q2", discarded()), entry(3, "q3"), entry(4, "m1", filed()));
    await runLabelEmail({ gmail: f.gmail, log: () => {} }, { dryRun: false, manifest });
    expect(f.read).toEqual(["q1", "q2"]);
    expect(f.modified).toEqual([
      { messageId: "q1", add: ["id-Processed/Filed"], remove: ["INBOX"] },
      { messageId: "q2", add: ["id-Processed/Discarded"], remove: [] },
      { messageId: "m1", add: ["id-Processed/Filed"], remove: ["L1", "INBOX"] },
    ]);
  });

  it("says in a dry run that it would label such an email and move it out of the Inbox", async () => {
    const f = fakeGmail(base, { q1: ["INBOX"] });
    const lines: string[] = [];
    await runLabelEmail({ gmail: f.gmail, log: (l) => lines.push(l) }, { dryRun: true, manifest: manifestOf(entry(1, "q1", filed())) });
    expect(f.modified).toEqual([]);
    expect(lines).toEqual(["q1: would add Processed/Filed and remove INBOX (1 filed, 0 discarded)"]);
  });

  it("sets an email with an unreadable document aside, reading its labels when it has none of the known ones, and creates the label", async () => {
    const f = fakeGmail({ ...base, "Demo receipts": "L9" }, { w1: ["L9", "INBOX"], w2: ["L9", "INBOX"] });
    const unreadable = { read: { unreadable: "blurred" } };
    const manifest = manifestOf(entry(1, "w1", unreadable), entry(2, "w2"));
    const lines: string[] = [];
    const result = await runLabelEmail({ gmail: f.gmail, log: (l) => lines.push(l) }, { dryRun: false, manifest });
    expect(f.read).toEqual(["w1"]);
    expect(f.created).toEqual(["Needs attention/Unreadable"]);
    expect(f.modified).toEqual([{ messageId: "w1", add: ["id-Needs attention/Unreadable"], remove: ["INBOX"] }]);
    expect(result.emails.map((e) => e.state)).toEqual(["set-aside", "open"]);
    expect(lines[0]).toBe("w1: added Needs attention/Unreadable and removed INBOX (unreadable: Scan 1.pdf)");
  });

  it("reads a personal-card email's labels, labels it, moves it out of the Inbox and marks it read", async () => {
    const f = fakeGmail({ ...base, "Demo receipts": "L9" }, { p1: ["L9", "INBOX", "UNREAD"] });
    const lines: string[] = [];
    await runLabelEmail({ gmail: f.gmail, log: (l) => lines.push(l) }, { dryRun: false, manifest: manifestOf(entry(1, "p1", { personalCard: "1111" })) });
    expect(f.read).toEqual(["p1"]);
    expect(f.modified).toEqual([{ messageId: "p1", add: ["id-Processed/Personal card"], remove: ["INBOX", "UNREAD"] }]);
    expect(lines).toEqual(["p1: added Processed/Personal card and removed INBOX, UNREAD (0 filed, 1 discarded)"]);
  });

  it("marks a personal-card email read when it is labelled already but still unread", async () => {
    const f = fakeGmail({ ...base, "Processed/Personal card": "L5" }, { p1: ["L5", "UNREAD"] });
    await runLabelEmail({ gmail: f.gmail, log: () => {} }, { dryRun: false, manifest: manifestOf(entry(1, "p1", { personalCard: "1111" })) });
    expect(f.modified).toEqual([{ messageId: "p1", add: [], remove: ["UNREAD"] }]);
  });

  it("takes Needs attention/Unreadable off an open email once its document is read", async () => {
    const f = fakeGmail({ ...base, "Needs attention/Unreadable": "L4" }, { m1: ["L1", "L4"] });
    const lines: string[] = [];
    await runLabelEmail({ gmail: f.gmail, log: (l) => lines.push(l) }, { dryRun: true, manifest: manifestOf(entry(1, "m1")) });
    expect(lines).toEqual(["m1: would remove Needs attention/Unreadable (still open: Scan 1.pdf)"]);
    await runLabelEmail({ gmail: f.gmail, log: () => {} }, { dryRun: false, manifest: manifestOf(entry(1, "m1")) });
    expect(f.modified).toEqual([{ messageId: "m1", add: [], remove: ["L4"] }]);
  });

  it("reports labels it could not read as a problem, still labels that email, and carries on", async () => {
    const f = fakeGmail(base, { q1: ["INBOX"], q2: ["INBOX"] });
    const gmail: LabelEmailGmail = {
      ...f.gmail,
      getLabelIds: async (id) => {
        if (id === "q1") throw new Error("boom");
        return f.gmail.getLabelIds(id);
      },
    };
    const result = await runLabelEmail({ gmail, log: () => {} }, { dryRun: false, manifest: manifestOf(entry(1, "q1", filed()), entry(2, "q2", filed())) });
    expect(result.problems).toEqual(["q1: could not read its labels, so it is not moved out of the Inbox: boom"]);
    expect(f.modified).toEqual([
      { messageId: "q1", add: ["id-Processed/Filed"], remove: [] },
      { messageId: "q2", add: ["id-Processed/Filed"], remove: ["INBOX"] },
    ]);
  });

  it("reports a failed label change as a problem and carries on", async () => {
    const f = fakeGmail(base, { m1: ["L1"], m2: ["L1"] });
    const gmail: LabelEmailGmail = {
      ...f.gmail,
      modifyLabels: async (id, change) => {
        if (id === "m1") throw new Error("boom");
        return f.gmail.modifyLabels(id, change);
      },
    };
    const result = await runLabelEmail({ gmail, log: () => {} }, { dryRun: false, manifest: manifestOf(entry(1, "m1", filed()), entry(2, "m2", filed())) });
    expect(result.problems).toEqual(["m1: boom"]);
    expect(f.modified.map((m) => m.messageId)).toEqual(["m2"]);
  });

  it("lets a refused sign-in through, from reading labels and from changing them", async () => {
    const f = fakeGmail(base, { q1: ["INBOX"], m1: ["L1"] });
    const refused = async (): Promise<never> => {
      throw new AuthError("Sign in again");
    };
    const run = (over: Partial<LabelEmailGmail>) =>
      runLabelEmail(
        { gmail: { ...f.gmail, ...over }, log: () => {} },
        { dryRun: false, manifest: manifestOf(entry(1, "q1", filed()), entry(2, "m1", filed())) },
      );
    await expect(run({ getLabelIds: refused })).rejects.toBeInstanceOf(AuthError);
    await expect(run({ modifyLabels: refused })).rejects.toBeInstanceOf(AuthError);
  });

  it("given the emails it may label, leaves every other alone, and doesn't ask for the labels of one", async () => {
    const f = fakeGmail(
      { ...base, [FILED_LABEL]: "L2" },
      { m1: ["L1"], m2: ["L1", "L2", "INBOX"], m3: ["L1"], q1: ["INBOX"], q2: ["INBOX"] },
    );
    const manifest = manifestOf(...["m1", "m3", "q1", "q2"].map((id, i) => entry(i, id, filed())));
    const only = new Set(["m3", "q2"]);
    const result = await runLabelEmail({ gmail: f.gmail, log: () => {} }, { dryRun: false, manifest, only });
    expect(f.read).toEqual(["q2"]);
    expect(f.modified.map((m) => m.messageId)).toEqual(["m3", "q2"]);
    expect(result.emails.map((e) => e.messageId)).toEqual(["m3", "q2"]);
  });

  it("lists and takes off the label it is given in place of To process, which it doesn't touch", async () => {
    const f = fakeGmail({ ...base, Receipts: "L7" }, { m1: ["L7", "L1", "INBOX"], m2: ["L7"] });
    const manifest = manifestOf(entry(1, "m1", filed()), entry(2, "m2"));
    const result = await runLabelEmail(
      { gmail: f.gmail, log: () => {} },
      { dryRun: false, manifest, waitingLabel: "Receipts" },
    );
    expect(f.modified).toEqual([{ messageId: "m1", add: ["id-Processed/Filed"], remove: ["L7", "INBOX"] }]);
    expect(result.emails.map((e) => e.state)).toEqual(["labelled", "open"]);
  });
});

describe("buildLabelEmailReport", () => {
  it("lists labelled, skipped and open emails", async () => {
    const f = fakeGmail(base, { m1: ["L1"], m2: ["L1"] });
    const result = await runLabelEmail({ gmail: f.gmail, log: () => {} }, { dryRun: true, manifest: manifestOf(entry(1, "m1", filed()), entry(2, "m2")) });
    const text = buildLabelEmailReport(result, { date: "2026-10-27" }).toString();
    expect(text).toContain("DRY RUN");
    expect(text).toContain("m1");
    expect(text).toContain("Scan 2.pdf");
  });

  it("lists emails set aside under Needs attention/Unreadable with their unreadable documents", async () => {
    const f = fakeGmail(base, { m1: ["L1", "INBOX"] });
    const result = await runLabelEmail({ gmail: f.gmail, log: () => {} }, { dryRun: true, manifest: manifestOf(entry(1, "m1", { read: { unreadable: "blurred" } })) });
    const text = buildLabelEmailReport(result, { date: "2026-10-28" }).toString();
    expect(text).toContain("| Would set aside in Needs attention/Unreadable | 1 |");
    expect(text).toContain("| m1 | Scan 1.pdf |");
  });
});

// #52b §2.10: each email's label change is its own Change, with the decision as its Why; a label the run makes for
// it joins that Change.
describe("runLabelEmail: what it tells the log", () => {
  it("changes each email's labels under its own key, with the decision as its Why", async () => {
    const f = fakeGmail({ ...base, [UNREADABLE_LABEL]: "L3" }, { m1: ["L1"], m2: ["L1", "INBOX"], m3: ["L1", "L3"] });
    const { events, keys } = recordingKeys();
    const { ensureLabel, modifyLabels } = f.gmail;
    f.gmail.ensureLabel = async (name) => (events.push(`ensureLabel ${name}`), ensureLabel(name));
    f.gmail.modifyLabels = async (id, change) => (events.push(`modifyLabels ${id}`), modifyLabels(id, change));
    const manifest = manifestOf(entry(1, "m1", filed()), entry(2, "m2", { read: { unreadable: "blurred" } }), entry(3, "m3"));

    await runLabelEmail({ gmail: f.gmail, log: () => {}, keys }, { dryRun: false, manifest });

    expect(events).toEqual([
      `under label:m1 "All its documents are decided: Processed/Filed"`,
      "ensureLabel Processed/Filed",
      "modifyLabels m1",
      "end label:m1",
      `under label:m2 "An unreadable document: set aside"`,
      "modifyLabels m2",
      "end label:m2",
      `under label:m3 "Still open, and no document is unreadable now"`,
      "modifyLabels m3",
      "end label:m3",
    ]);
  });

  it("a dry run opens no key", async () => {
    const f = fakeGmail(base, { m1: ["L1"] });
    const { events, keys } = recordingKeys();
    await runLabelEmail({ gmail: f.gmail, log: () => {}, keys }, { dryRun: true, manifest: manifestOf(entry(1, "m1", filed())) });
    expect(events).toEqual([]);
  });

  it("on the logged ports, the label it makes and the email's label change are one Change in the log", async () => {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    fakes.gmail.labels.set(TO_PROCESS_LABEL, ["m1", "m2"]);
    fakes.gmail.inbox.add("m1");
    const logged = withLog(fakes, demoContext(tool, { via: "CLI receipts-inbox label-email", why: "Label processed emails" }));

    await runLabelEmail(
      { gmail: await logged.openGmail(), log: () => {}, keys: logged },
      { dryRun: false, manifest: manifestOf(entry(1, "m1", filed()), entry(2, "m2", discarded())) },
    );

    const rows = (await logRows(fakes, toolFolder)).filter((r) => r.Kind === "label");
    expect(rows.map((r) => [r.What, r.From, r.To, r.Why, r.Change])).toEqual([
      ["", "", FILED_LABEL, LABEL_MADE_WHY, `${DEMO_RUN}-1`],
      ["m1", `${TO_PROCESS_LABEL}, ${INBOX_LABEL}`, FILED_LABEL, "All its documents are decided: Processed/Filed", `${DEMO_RUN}-1`],
      ["", "", DISCARDED_LABEL, LABEL_MADE_WHY, `${DEMO_RUN}-2`],
      ["m2", TO_PROCESS_LABEL, DISCARDED_LABEL, "All its documents are decided: Processed/Discarded", `${DEMO_RUN}-2`],
    ]);
  });
});
