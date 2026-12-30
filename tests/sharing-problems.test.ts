import { describe, expect, it } from "vitest";
import type { PermissionInfo } from "../src/shared/google/drive";
import { findSharingFlags, type SharingTarget } from "../src/tools/sharing-check/flags";
import { sharingProblems } from "../src/tools/sharing-check/problems";

// Made-up accounts at example.org and made-up IDs only.
const NOW = new Date("2026-10-27T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const ALLOWED = ["admin@example.org", "support@example.org"];

function person(name: string, over: Partial<PermissionInfo> = {}): PermissionInfo {
  return {
    id: `perm-${name}`,
    type: "user",
    role: "writer",
    deleted: false,
    inherited: true,
    emailAddress: `${name}@example.org`,
    ...over,
  };
}
function link(over: Partial<PermissionInfo> = {}): PermissionInfo {
  return { id: "anyoneWithLink", type: "anyone", role: "reader", deleted: false, inherited: true, ...over };
}
function place(kind: SharingTarget["kind"], id: string, permissions: PermissionInfo[]): SharingTarget {
  return { kind, id, label: `Finance / ${id}`, permissions };
}

const admin = person("admin", { inherited: false });
const support = person("support", { inherited: false });
const members = [admin, support];

function problemsOf(targets: SharingTarget[]) {
  return sharingProblems(targets, findSharingFlags(targets, NOW, ALLOWED));
}
/** Each problem as "<target ID> <permission ID> <flags>". */
function subjects(targets: SharingTarget[]): string[] {
  return problemsOf(targets).problems.map((p) => `${p.target.id} ${p.permissionId} ${p.flags.join(",")}`);
}

describe("sharingProblems: one problem per subject", () => {
  it("raises nothing when nothing is flagged", () => {
    const targets = [place("drive", "drive", members), place("month", "October", [person("admin"), person("support")])];
    expect(problemsOf(targets).problems).toEqual([]);
  });

  it("raises a direct-extra on its own target, naming the target and the permission", () => {
    const guest = person("guest", { inherited: false });
    const targets = [place("drive", "drive", members), place("inbox", "Inbox", [guest])];
    expect(problemsOf(targets).problems).toEqual([
      {
        target: { id: "Inbox", kind: "inbox", label: "Finance / Inbox" },
        permissionId: "perm-guest",
        permission: guest,
        who: "guest@example.org",
        flags: ["direct-extra"],
        openToAnyone: false,
        reaches: [],
      },
    ]);
  });

  it("puts several flags on one permission into one problem", () => {
    const ends = new Date(NOW.getTime() + 3 * DAY).toISOString();
    const targets = [
      place("drive", "drive", members),
      place("month", "October", [person("guest", { inherited: false, expirationTime: ends })]),
    ];
    expect(subjects(targets)).toEqual(["October perm-guest expiring,direct-extra"]);
  });

  it("marks a problem about a link open to anyone, and only that one", () => {
    const ends = new Date(NOW.getTime() + 3 * DAY).toISOString();
    const targets = [
      place("drive", "drive", members),
      place("month", "October", [
        link({ inherited: false, expirationTime: ends }),
        person("guest", { inherited: false }),
      ]),
    ];
    const problems = problemsOf(targets).problems;
    expect(problems.map((p) => [p.permissionId, p.flags, p.openToAnyone])).toEqual([
      ["anyoneWithLink", ["expiring", "link", "direct-extra"], true],
      ["perm-guest", ["direct-extra"], false],
    ]);
  });

  it("keeps a direct-extra on each folder it's given on", () => {
    const guest = person("guest", { inherited: false });
    const targets = [
      place("drive", "drive", members),
      place("month", "September", [guest]),
      place("month", "October", [guest]),
    ];
    expect(subjects(targets)).toEqual(["September perm-guest direct-extra", "October perm-guest direct-extra"]);
  });

  it("raises a person missing from one month folder on that folder, with their permission ID", () => {
    const finance = person("finance");
    const targets = [
      place("month", "August", [finance]),
      place("month", "September", [finance]),
      place("month", "October", []),
    ];
    expect(problemsOf(targets).problems).toEqual([
      expect.objectContaining({
        target: { id: "October", kind: "month", label: "Finance / October" },
        permissionId: "perm-finance",
        who: "finance@example.org",
        flags: ["missing-from-month"],
      }),
    ]);
  });

  it("carries a missing person's permission as the other month folders list it, not as the finance sheet does", () => {
    // The finance contact isn't a member of the shared drive: they comment on the finance sheet and read the month
    // folders, each given directly. Drive gives one account one permission ID on every file.
    const onSheet = person("finance", { role: "commenter", inherited: false });
    const onMonth = person("finance", { role: "reader", inherited: false });
    const targets = [
      place("drive", "drive", members),
      place("spreadsheet", "Sheet", [person("admin"), person("support"), onSheet]),
      place("year", "2026", [person("admin"), person("support")]),
      place("month", "August", [person("admin"), person("support"), onMonth]),
      place("month", "September", [person("admin"), person("support"), onMonth]),
      place("month", "October", [person("admin"), person("support")]),
    ];
    const october = problemsOf(targets).problems.filter((p) => p.target.id === "October");
    expect(october.map((p) => [p.permissionId, p.flags, p.permission])).toEqual([
      ["perm-finance", ["missing-from-month"], onMonth],
    ]);
  });

  it("doesn't mark a month folder that lacks the other month folders' link as open to anyone", () => {
    // August and September are shared by link, each on the folder itself. October is new and has no link.
    const direct = link({ inherited: false });
    const targets = [
      place("drive", "drive", members),
      place("year", "2026", [person("admin"), person("support")]),
      place("month", "August", [person("admin"), person("support"), direct]),
      place("month", "September", [person("admin"), person("support"), direct]),
      place("month", "October", [person("admin"), person("support")]),
    ];
    const problems = problemsOf(targets).problems;
    expect(problems.filter((p) => p.openToAnyone).map((p) => p.target.id)).toEqual(["August", "September"]);
    expect(problems.filter((p) => p.target.id === "October").map((p) => [p.flags, p.openToAnyone])).toEqual([
      [["missing-from-month"], false],
    ]);
  });

  it("keeps the problem's target first among problems in the order the targets were read", () => {
    const guest = person("guest", { inherited: false });
    const targets = [
      place("drive", "drive", members),
      place("month", "October", [guest]),
      place("inbox", "Inbox", [guest]),
    ];
    expect(subjects(targets)).toEqual(["October perm-guest direct-extra", "Inbox perm-guest direct-extra"]);
  });

  it("lists every target read as the check's scope, flagged or not", () => {
    const targets = [place("drive", "drive", members), place("month", "October", []), place("log", "Log", [])];
    expect(problemsOf(targets).read).toEqual([
      { id: "drive", kind: "drive", label: "Finance / drive" },
      { id: "October", kind: "month", label: "Finance / October" },
      { id: "Log", kind: "log", label: "Finance / Log" },
    ]);
  });
});

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

describe("sharingProblems: a permission fact raised once, where it's given (Q1 (a))", () => {
  it("raises a deleted account inherited into 15 folders once, on the shared drive, reaching the 15", () => {
    const gone = person("gone", { deleted: true });
    const inherited = (kind: SharingTarget["kind"], id: string) =>
      place(kind, id, [...members.map((m) => ({ ...m, inherited: true })), gone]);
    const targets = [
      place("drive", "drive", [...members, { ...gone, inherited: false }]),
      inherited("year", "2026"),
      ...MONTHS.map((m) => inherited("month", m)),
      inherited("inbox", "Inbox"),
    ];
    const problems = problemsOf(targets).problems;
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ target: { id: "drive" }, permissionId: "perm-gone", flags: ["deleted"] });
    expect(problems[0]!.reaches.map((r) => r.id)).toEqual(["2026", ...MONTHS, "Inbox"]);
  });

  it("raises a link set on the year folder and inherited by the months once, on the year folder", () => {
    const targets = [
      place("drive", "drive", members),
      place("year", "2026", [link({ inherited: false })]),
      place("month", "September", [link()]),
      place("month", "October", [link()]),
    ];
    const problems = problemsOf(targets).problems;
    expect(subjects(targets)).toEqual(["2026 anyoneWithLink link"]);
    expect(problems[0]!.openToAnyone).toBe(true);
    expect(problems[0]!.reaches.map((r) => r.id)).toEqual(["September", "October"]);
  });

  it("raises a link given directly on one month folder on its own, beside the year folder's", () => {
    const targets = [
      place("drive", "drive", members),
      place("year", "2026", [link({ inherited: false })]),
      place("month", "September", [link()]),
      place("month", "October", [link({ inherited: false })]),
    ];
    expect(subjects(targets)).toEqual(["2026 anyoneWithLink link", "October anyoneWithLink link,direct-extra"]);
    expect(problemsOf(targets).problems[1]!.reaches).toEqual([]);
  });

  it("raises a fact inherited everywhere it was read on the highest target it reaches", () => {
    // On the test copy: a link on the year folder, which isn't read, reaches the test folder and its months.
    const targets = [
      place("drive", "drive", members),
      place("test-folder", "Test copy", [link()]),
      place("month", "October", [link()]),
      place("inbox", "Inbox", [link()]),
    ];
    const problems = problemsOf(targets).problems;
    expect(subjects(targets)).toEqual(["Test copy anyoneWithLink link"]);
    expect(problems[0]!.reaches.map((r) => r.id)).toEqual(["October", "Inbox"]);
  });

  it("folds into the shared drive or the top folder only what they can hold", () => {
    // The finance sheet and production's Tool folder needn't sit in the year folder, so a link they inherit
    // is never put on the year folder's grant.
    const targets = [
      place("drive", "drive", members),
      place("year", "2026", [link({ inherited: false })]),
      place("spreadsheet", "Sheet", [link()]),
      place("tool-folder", "Tool", [admin, support, link()]),
      place("tool-spreadsheet", "Tool sheet", [admin, support, link()]),
    ];
    expect(subjects(targets)).toEqual([
      "2026 anyoneWithLink link",
      "Sheet anyoneWithLink link",
      "Tool anyoneWithLink link",
    ]);
    expect(problemsOf(targets).problems[2]!.reaches.map((r) => r.id)).toEqual(["Tool sheet"]);
  });

  it("puts expiring access given on the shared drive on the drive, not on each folder", () => {
    const ends = new Date(NOW.getTime() + 3 * DAY).toISOString();
    const visitor = person("visitor", { expirationTime: ends });
    const targets = [
      place("drive", "drive", [...members, { ...visitor, inherited: false }]),
      place("month", "October", [visitor]),
      place("month", "November", [visitor]),
    ];
    expect(subjects(targets)).toEqual(["drive perm-visitor expiring"]);
  });
});

describe("sharingProblems: the Tool folder's people", () => {
  it("raises one problem per person on the Tool folder, reaching the tool spreadsheet and the log", () => {
    const guest = person("guest");
    const targets = [
      place("tool-folder", "Tool", [admin, support, { ...guest, inherited: false }]),
      place("tool-spreadsheet", "Tool sheet", [admin, support, guest]),
      place("log", "Log", [admin, support, guest]),
    ];
    const problems = problemsOf(targets).problems;
    expect(subjects(targets)).toEqual(["Tool perm-guest tool-extra"]);
    expect(problems[0]!.reaches.map((r) => r.id)).toEqual(["Tool sheet", "Log"]);
  });

  it("raises a grant given directly on the tool spreadsheet or the log on its own", () => {
    const guest = person("guest", { inherited: false });
    const targets = [
      place("tool-folder", "Tool", [admin, support]),
      place("tool-spreadsheet", "Tool sheet", [admin, support, guest]),
      place("log", "Log", [admin, support, guest]),
    ];
    expect(subjects(targets)).toEqual(["Tool sheet perm-guest tool-extra", "Log perm-guest tool-extra"]);
  });

  it("keeps an inherited grant on the tool spreadsheet when the Tool folder wasn't read", () => {
    const targets = [place("tool-spreadsheet", "Tool sheet", [admin, support, person("guest")])];
    expect(subjects(targets)).toEqual(["Tool sheet perm-guest tool-extra"]);
  });
});
