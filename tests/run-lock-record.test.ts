import { describe, expect, it } from "vitest";
import {
  RUN_LOCK_HEADERS,
  bannerText,
  claim,
  judge,
  localIso,
  readRecord,
  recordWrites,
  refusal,
  takeoverNote,
  type LockRecord,
} from "../src/shared/run-lock/record";

// The run lock's record (#53 §4): who holds the lock, read as a verdict. Pure. People and IDs are synthetic.

const NOW = new Date("2026-11-14T15:30:00.000Z");
const ME = { runId: "20261114-163000-aaaaaa", host: "Support-Mac#sssstttt" };
const nobodyAlive = (): boolean => false;

const FREE: LockRecord = { run: "", person: "", via: "", what: "", started: "", refreshed: "", step: "", process: "" };

function held(over: Partial<LockRecord> = {}): LockRecord {
  return {
    run: "20261114-161500-bbbbbb",
    person: "Admin A (admin.a@example.org)",
    via: "app",
    what: "Mark rows that need no receipt",
    started: "2026-11-14T16:15:00+01:00",
    refreshed: "2026-11-14T16:29:00+01:00",
    step: "2 of 5: Marking (3) March 2026",
    process: "Admin-Mac#aaaabbbb:4242",
    ...over,
  };
}

describe("judge", () => {
  it("finds a blank Run free", () => {
    expect(judge(FREE, NOW, ME, nobodyAlive).kind).toBe("free");
  });

  it("finds our own run ours", () => {
    expect(judge(held({ run: ME.runId }), NOW, ME, nobodyAlive).kind).toBe("ours");
  });

  it("finds another run refreshed a minute ago held", () => {
    expect(judge(held(), NOW, ME, nobodyAlive)).toEqual({ kind: "held", record: held(), clockAhead: false });
  });

  it("holds a record refreshed exactly 10 minutes ago, and finds one refreshed 10:01 ago stale", () => {
    expect(judge(held({ refreshed: "2026-11-14T16:20:00+01:00" }), NOW, ME, nobodyAlive).kind).toBe("held");
    const old = held({ refreshed: "2026-11-14T16:19:59+01:00" });
    expect(judge(old, NOW, ME, nobodyAlive)).toEqual({ kind: "stale", record: old });
  });

  it("finds a filled Run with a blank or unreadable Refreshed stale", () => {
    expect(judge(held({ refreshed: "" }), NOW, ME, nobodyAlive).kind).toBe("stale");
    expect(judge(held({ refreshed: "yesterday" }), NOW, ME, nobodyAlive).kind).toBe("stale");
    expect(judge(held({ refreshed: "2026-11-14" }), NOW, ME, nobodyAlive).kind).toBe("stale");
  });

  it("holds a record refreshed more than 2 minutes in the future, and says the holder's clock looks wrong", () => {
    const ahead = held({ refreshed: "2026-11-14T16:32:01+01:00" });
    expect(judge(ahead, NOW, ME, nobodyAlive)).toEqual({ kind: "held", record: ahead, clockAhead: true });
    const slightly = held({ refreshed: "2026-11-14T16:32:00+01:00" });
    expect(judge(slightly, NOW, ME, nobodyAlive)).toEqual({ kind: "held", record: slightly, clockAhead: false });
  });

  it("finds a run on this Mac whose process is gone dead, at once", () => {
    const record = held({ process: "Support-Mac#sssstttt:4242" });
    expect(judge(record, NOW, ME, nobodyAlive)).toEqual({ kind: "dead", record });
    expect(judge(record, NOW, ME, (pid) => pid === 4242).kind).toBe("held");
  });

  it("knows this Mac by its letters, so a crashed run is dead after the Mac's name changed too", () => {
    const record = held({ process: "Support-Mac-2.local#sssstttt:4242" });
    expect(judge(record, NOW, ME, nobodyAlive)).toEqual({ kind: "dead", record });
  });

  it("holds another Mac's run, whatever runs here, even when both Macs have one name", () => {
    expect(judge(held({ process: "Support-Mac#aaaabbbb:4242" }), NOW, ME, nobodyAlive).kind).toBe("held");
    expect(judge(held({ process: "Admin-Mac#aaaabbbb:4242" }), NOW, ME, nobodyAlive).kind).toBe("held");
  });

  it.each([
    ["the version before, with this Mac's name", "Support-Mac:4242"],
    ["the version before, with another name", "Admin-Mac:4242"],
    ["no process number", "Support-Mac#sssstttt"],
    ["letters of the wrong length", "Support-Mac#ssss:4242"],
    ["a blank Process", ""],
  ])("holds a record it can't place, from %s, until it goes stale after 10 minutes", (_what, process) => {
    expect(judge(held({ process }), NOW, ME, nobodyAlive).kind).toBe("held");
    expect(judge(held({ process, refreshed: "2026-11-14T16:20:00+01:00" }), NOW, ME, nobodyAlive).kind).toBe("held");
    expect(judge(held({ process, refreshed: "2026-11-14T16:19:59+01:00" }), NOW, ME, nobodyAlive).kind).toBe("stale");
  });

  it("holds a run by a Mac with no letters when this one has none either, though the names match", () => {
    const me = { ...ME, host: "Support-Mac" };
    expect(judge(held({ process: "Support-Mac:4242" }), NOW, me, nobodyAlive).kind).toBe("held");
  });
});

describe("refusal", () => {
  const HERE = "Support-Mac#sssstttt";
  const onThisMac = { process: "Support-Mac#sssstttt:4242" };

  it("says a run on another Mac is on another Mac, in the ticket's words", () => {
    const record = held({
      person: "Example Admin",
      started: "2027-01-04T10:05:00+01:00",
      step: "",
      process: "Support-Mac#aaaabbbb:4242",
    });
    expect(refusal({ record, clockAhead: false }, "DD.MM.YYYY", HERE)).toBe(
      "A run is going on another Mac: Mark rows that need no receipt, started by Example Admin (app) at 10:05 on 04.01.2027. Try again when it finishes.",
    );
  });

  it("names what, who, how, when in the program's date format, and the step, for a run on this Mac", () => {
    expect(refusal({ record: held(onThisMac), clockAhead: false }, "MM/DD/YYYY", HERE)).toBe(
      "A run is going: Mark rows that need no receipt, started by Admin A (admin.a@example.org) (app) at 16:15 on 11/14/2026. 2 of 5: Marking (3) March 2026. Try again when it finishes.",
    );
  });

  it("leaves out a blank step, and says when the holder's clock looks wrong", () => {
    const record = held({ step: "", via: "CLI receipts-inbox pull" });
    expect(refusal({ record, clockAhead: true }, "DD.MM.YYYY", HERE)).toBe(
      "A run is going on another Mac: Mark rows that need no receipt, started by Admin A (admin.a@example.org) (CLI receipts-inbox pull) at 16:15 on 14.11.2026. Try again when it finishes. The clock on the Mac running it looks wrong, so it won't time out on its own.",
    );
  });

  it.each(["Admin-Mac:4242", "Support-Mac:4242", ""])(
    "doesn't say which Mac when the record can't tell: Process %j",
    (process) => {
      expect(refusal({ record: held({ process }), clockAhead: false }, "DD.MM.YYYY", HERE)).toMatch(
        /^A run is going: /,
      );
    },
  );

  it("never shows a bank identifier someone typed into What", () => {
    const record = held({ ...onThisMac, what: "Pay DE00123456780000009876" });
    const text = refusal({ record, clockAhead: false }, "DD.MM.YYYY", HERE);
    expect(text).toContain("A run is going: Pay …, started by");
    expect(text).not.toMatch(/\d{8}/);
  });

  it("never shows the Mac's name or its letters, and nor does the banner", () => {
    for (const text of [
      refusal({ record: held(), clockAhead: false }, "DD.MM.YYYY", HERE),
      bannerText(held(), "DD.MM.YYYY", HERE),
    ])
      expect(text).not.toMatch(/Admin-Mac|aaaabbbb|Support-Mac|sssstttt/);
  });
});

describe("bannerText", () => {
  const rest =
    "Mark rows that need no receipt, started by Admin A (admin.a@example.org) at 16:15 on 14.11.2026. 2 of 5: Marking (3) March 2026. You can look around; changes wait until it finishes.";

  it.each([
    ["another Mac", "Support-Mac#aaaabbbb:4242", "A run is going on another Mac: "],
    ["this Mac", "Support-Mac#sssstttt:4242", "A run is going: "],
    ["this Mac under an older name", "Old-Name#sssstttt:4242", "A run is going: "],
    ["a Mac the record can't tell", "Support-Mac:4242", "A run is going: "],
  ])("for a run on %s", (_which, process, start) => {
    expect(bannerText(held({ process }), "DD.MM.YYYY", "Support-Mac#sssstttt")).toBe(start + rest);
  });
});

describe("the Run lock tab's row", () => {
  it("is read by header name, as the first row under the header, wherever the columns are", () => {
    const rows = [
      ["Step", "Run", "Person", "Via", "What", "Started", "Refreshed", "Process", "Added later"],
      [
        "2 of 5: Marking (3) March 2026",
        "20261114-161500-bbbbbb",
        "Admin A",
        "app",
        "Mark rows",
        "s",
        "r",
        "Admin-Mac#aaaabbbb:4242",
        "x",
      ],
      [],
      ["The tools keep row 2. Don't edit it while a run is going."],
    ];
    const { record, row } = readRecord(rows);
    expect(row).toBe(1);
    expect(record).toEqual({
      run: "20261114-161500-bbbbbb",
      person: "Admin A",
      via: "app",
      what: "Mark rows",
      started: "s",
      refreshed: "r",
      step: "2 of 5: Marking (3) March 2026",
      process: "Admin-Mac#aaaabbbb:4242",
    });
  });

  it("reads a tab with only its header as free", () => {
    const { record, row } = readRecord([[...RUN_LOCK_HEADERS]]);
    expect(row).toBe(1);
    expect(record.run).toBe("");
  });

  it("writes every column of the row in one set of writes, clearing the blank ones", () => {
    const at = readRecord([["Run", "Person", "Via", "What", "Started", "Refreshed", "Step", "Process"]]);
    const writes = recordWrites({ ...held(), step: "" }, at);
    expect(writes).toHaveLength(8);
    expect(writes.every((w) => w.row === 1)).toBe(true);
    expect(writes.find((w) => w.col === 0)?.value).toEqual({ kind: "text", text: "20261114-161500-bbbbbb" });
    expect(writes.find((w) => w.col === 6)?.value).toEqual({ kind: "clear" });
  });
});

describe("claim", () => {
  it("is a whole record: a run ID in local time, Started and Refreshed with the offset, What scrubbed, and this process", () => {
    const record = claim(
      {
        person: "Support S (support@example.org)",
        via: "CLI fill-categories",
        what: "Fill DE00123456780000009876",
        host: "Support-Mac#sssstttt",
        pid: 77,
      },
      { now: NOW, offsetMinutes: 60, hex: "c0ffee" },
    );
    expect(record).toEqual({
      run: "20261114-163000-c0ffee",
      person: "Support S (support@example.org)",
      via: "CLI fill-categories",
      what: "Fill …",
      started: "2026-11-14T16:30:00+01:00",
      refreshed: "2026-11-14T16:30:00+01:00",
      step: "",
      process: "Support-Mac#sssstttt:77",
    });
  });

  it("writes a negative or half-hour offset as ISO 8601 does", () => {
    expect(localIso(NOW, -300)).toBe("2026-11-14T10:30:00-05:00");
    expect(localIso(NOW, 330)).toBe("2026-11-14T21:00:00+05:30");
    expect(localIso(NOW, 0)).toBe("2026-11-14T15:30:00+00:00");
  });
});

describe("takeoverNote", () => {
  it("says which run stopped where, and that its work is kept", () => {
    expect(takeoverNote(held(), "DD.MM.YYYY")).toBe(
      "The last run (Mark rows that need no receipt, started by Admin A (admin.a@example.org) at 16:15 on 14.11.2026) stopped at 2 of 5: Marking (3) March 2026. What it did is kept.",
    );
    expect(takeoverNote(held({ step: "", started: "" }), "DD.MM.YYYY")).toBe(
      "The last run (Mark rows that need no receipt, started by Admin A (admin.a@example.org)) stopped before its first step. What it did is kept.",
    );
  });
});
