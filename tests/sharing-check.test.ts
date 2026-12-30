import { describe, expect, it } from "vitest";
import type { PermissionInfo } from "../src/shared/google/drive";
import { checkSharing, describeWho, findSharingFlags, type SharingTarget } from "../src/tools/sharing-check/flags";
import { buildSharingReport } from "../src/tools/sharing-check/report";

const NOW = new Date("2026-10-27T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function perm(over: Partial<PermissionInfo> & { emailAddress: string }): PermissionInfo {
  return { id: over.emailAddress, type: "user", role: "writer", deleted: false, inherited: true, ...over };
}

const ann = perm({ emailAddress: "ann@example.org" });
const bob = perm({ emailAddress: "bob@example.org" });
const cat = perm({ emailAddress: "cat@example.org" });

function target(kind: SharingTarget["kind"], label: string, permissions: PermissionInfo[]): SharingTarget {
  return { kind, id: `id-${label}`, label, permissions };
}

const drive = target("drive", "Shared drive", [
  { ...ann, inherited: false },
  { ...bob, inherited: false },
]);

function kinds(targets: SharingTarget[]): string[] {
  return findSharingFlags(targets, NOW).map((f) => `${f.kind}:${f.target}`);
}

describe("describeWho", () => {
  it("names a user by email, a domain by domain, a link by words", () => {
    expect(describeWho(ann)).toBe("ann@example.org");
    expect(describeWho({ ...ann, type: "domain", emailAddress: undefined, domain: "example.org" })).toBe("everyone at example.org");
    expect(describeWho({ ...ann, type: "anyone", emailAddress: undefined })).toBe("anyone with the link");
  });
});

describe("findSharingFlags", () => {
  it("raises nothing when everyone is inherited and current", () => {
    expect(kinds([drive, target("spreadsheet", "Sheet", [ann, bob]), target("inbox", "Inbox", [ann, bob])])).toEqual([]);
  });

  it("flags an expired permission", () => {
    const expired = { ...cat, expirationTime: new Date(NOW.getTime() - DAY).toISOString() };
    expect(kinds([drive, target("spreadsheet", "Sheet", [ann, expired])])).toEqual(["expired:Sheet"]);
  });

  it("flags one expiring in 14 days, but not 14 days and a bit", () => {
    const at = (ms: number) => ({ ...cat, expirationTime: new Date(NOW.getTime() + ms).toISOString() });
    expect(kinds([target("year", "Year", [at(14 * DAY)])])).toEqual(["expiring:Year"]);
    expect(kinds([target("year", "Year", [at(14 * DAY + 1000)])])).toEqual([]);
    expect(kinds([target("year", "Year", [at(DAY)])])).toEqual(["expiring:Year"]);
  });

  it("flags a deleted account", () => {
    expect(kinds([target("year", "Year", [{ ...cat, deleted: true }])])).toEqual(["deleted:Year"]);
  });

  it("flags anyone with the link on any target", () => {
    const link: PermissionInfo = { id: "anyone", type: "anyone", role: "reader", deleted: false, inherited: false };
    expect(kinds([target("month", "July", [link])])).toContain("link:July");
  });

  it("flags a direct permission the drive members lack, on a month, the sheet and the inbox", () => {
    const direct = { ...cat, inherited: false };
    expect(kinds([drive, target("spreadsheet", "Sheet", [ann, direct])])).toEqual(["direct-extra:Sheet"]);
    expect(kinds([drive, target("inbox", "Inbox", [direct])])).toEqual(["direct-extra:Inbox"]);
    expect(kinds([drive, target("month", "July", [direct])])).toEqual(["direct-extra:July"]);
  });

  it("does not flag a direct permission a drive member has, or a direct one on the year folder", () => {
    expect(kinds([drive, target("month", "July", [{ ...ann, inherited: false }])])).toEqual([]);
    expect(kinds([drive, target("year", "Year", [{ ...cat, inherited: false }])])).toEqual([]);
  });

  it("matches people by email without regard to case", () => {
    const shout = { ...ann, emailAddress: "ANN@Example.org", inherited: false };
    expect(kinds([drive, target("month", "July", [shout])])).toEqual([]);
  });

  it("flags a month folder missing someone every other month has", () => {
    const months = [
      target("month", "January", [ann, bob, cat]),
      target("month", "February", [ann, bob, cat]),
      target("month", "March", [ann, bob]),
    ];
    const flags = findSharingFlags(months, NOW);
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ kind: "missing-from-month", target: "March", who: "cat@example.org" });
  });

  it("does not compare month folders when fewer than three exist", () => {
    const months = [target("month", "January", [ann, bob]), target("month", "February", [ann])];
    expect(kinds(months)).toEqual([]);
  });

  it("does not flag a month folder when the others differ among themselves", () => {
    const months = [
      target("month", "January", [ann, bob]),
      target("month", "February", [ann, cat]),
      target("month", "March", [ann]),
    ];
    expect(kinds(months)).toEqual([]);
  });
});

describe("findSharingFlags: the program's other places", () => {
  it("flags a direct permission the drive members lack on Bank statements, as on the finance folders", () => {
    const direct = { ...cat, inherited: false };
    expect(kinds([drive, target("bank-statements", "Bank statements", [ann, direct])])).toEqual([
      "direct-extra:Bank statements",
    ]);
  });

  it("does not flag a direct permission on the test folder, as on the year folder it stands in for", () => {
    expect(kinds([drive, target("test-folder", "Test", [{ ...cat, inherited: false }])])).toEqual([]);
  });
});

describe("findSharingFlags: the Tool folder's people", () => {
  const admin = perm({ emailAddress: "admin@example.org" });
  const support = perm({ emailAddress: "support@example.org" });
  const allowed = ["admin@example.org", "support@example.org"];
  const toolKinds = (targets: SharingTarget[], allow: readonly string[] = allowed) =>
    findSharingFlags(targets, NOW, allow).map((f) => `${f.kind}:${f.target}:${f.who}`);

  it("flags anyone but the admin and support on the Tool folder, inherited or given directly", () => {
    expect(toolKinds([target("tool-folder", "Tool", [admin, support, ann, { ...bob, inherited: false }])])).toEqual([
      "tool-extra:Tool:ann@example.org",
      "tool-extra:Tool:bob@example.org",
    ]);
  });

  it("flags the same on the tool spreadsheet and the year's log", () => {
    expect(toolKinds([target("tool-spreadsheet", "Tool sheet", [admin, cat]), target("log", "Log 2026", [cat])])).toEqual([
      "tool-extra:Tool sheet:cat@example.org",
      "tool-extra:Log 2026:cat@example.org",
    ]);
  });

  it("matches the admin and support without regard to case", () => {
    expect(toolKinds([target("tool-folder", "Tool", [perm({ emailAddress: "Admin@Example.org" })])])).toEqual([]);
  });

  it("flags a link there as a link, not as tool-extra", () => {
    const link: PermissionInfo = { id: "anyoneWithLink", type: "anyone", role: "reader", deleted: false, inherited: false };
    expect(toolKinds([target("tool-folder", "Tool", [admin, link])])).toEqual(["link:Tool:anyone with the link"]);
  });

  it("flags a domain grant there", () => {
    const domain: PermissionInfo = { id: "domain-1", type: "domain", role: "reader", deleted: false, inherited: true, domain: "example.org" };
    expect(toolKinds([target("tool-folder", "Tool", [domain])])).toEqual(["tool-extra:Tool:everyone at example.org"]);
  });

  it("is off with no admin or support address, and the check says so", () => {
    const targets = [target("tool-folder", "Tool", [ann])];
    expect(toolKinds(targets, [])).toEqual([]);
    expect(findSharingFlags(targets, NOW)).toEqual([]);
    expect(checkSharing(targets, NOW, []).toolPeopleChecked).toBe(false);
    expect(checkSharing(targets, NOW, allowed)).toMatchObject({
      toolPeopleChecked: true,
      flags: [expect.objectContaining({ kind: "tool-extra" })],
    });
  });

  it("leaves the finance folders' rules as they were for the admin and support", () => {
    expect(toolKinds([drive, target("month", "July", [{ ...admin, inherited: false }])])).toEqual([
      "direct-extra:July:admin@example.org",
    ]);
  });
});

describe("buildSharingReport", () => {
  it("keeps the report's text: IDs reach the flags but not the report", () => {
    const link: PermissionInfo = {
      id: "anyoneWithLink",
      type: "anyone",
      role: "reader",
      deleted: false,
      inherited: false,
    };
    const targets = [drive, target("month", "July", [link])];
    const text = buildSharingReport(targets, findSharingFlags(targets, NOW), {
      date: "2026-10-27",
      sheetLabel: "test copy",
    }).toString();
    expect(text).toBe(
      [
        "# ACU Int'l Books: sharing check",
        "",
        "2026-10-27. Spreadsheet: test copy. Read only: nothing in Drive or the sheet was changed.",
        "",
        "## Flags",
        "",
        "| Flag | Where | Who | Detail |",
        "| --- | --- | --- | --- |",
        "| link | July | anyone with the link | reader for anyone with the link |",
        "| direct-extra | July | anyone with the link | reader, given directly; not a member of the shared drive |",
        "",
        "## Who can open what",
        "",
        "### Shared drive (drive)",
        "",
        "| Who | Role | Access | Expires |",
        "| --- | --- | --- | --- |",
        "| ann@example.org | writer | direct |  |",
        "| bob@example.org | writer | direct |  |",
        "",
        "### July (month)",
        "",
        "| Who | Role | Access | Expires |",
        "| --- | --- | --- | --- |",
        "| anyone with the link | reader | direct |  |",
        "",
      ].join("\n"),
    );
  });
});

describe("findSharingFlags: IDs", () => {
  it("carries the target's ID and the permission's ID on each flag", () => {
    const expired = { ...cat, id: "perm-cat", expirationTime: new Date(NOW.getTime() - DAY).toISOString() };
    const flags = findSharingFlags([{ kind: "year", id: "folder-2026", label: "Year", permissions: [expired] }], NOW);
    expect(flags).toEqual([
      expect.objectContaining({ kind: "expired", target: "Year", targetId: "folder-2026", permissionId: "perm-cat" }),
    ]);
  });

  it("gives a missing-from-month flag the person's permission ID from the other month folders", () => {
    const catPerm = { ...cat, id: "perm-cat" };
    const months = [
      { kind: "month" as const, id: "folder-jan", label: "January", permissions: [ann, catPerm] },
      { kind: "month" as const, id: "folder-feb", label: "February", permissions: [ann, catPerm] },
      { kind: "month" as const, id: "folder-mar", label: "March", permissions: [ann] },
    ];
    expect(findSharingFlags(months, NOW)).toEqual([
      expect.objectContaining({ kind: "missing-from-month", targetId: "folder-mar", permissionId: "perm-cat" }),
    ]);
  });
});
