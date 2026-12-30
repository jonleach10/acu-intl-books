// One problem per thing the admin fixes in Drive. Pure: takes the targets read and their
// flags, returns one problem per subject (target ID, permission ID).

import type { PermissionInfo } from "../../shared/google/drive";
import type { FlagKind, SharingFlag, SharingTarget, TargetKind } from "./flags";

/** A target as a problem names it. */
export interface SharingPlaceRef {
  id: string;
  kind: TargetKind;
  label: string;
}

export interface SharingProblem {
  target: SharingPlaceRef;
  permissionId: string;
  /** The permission as the target lists it; for `missing-from-month`, as the other month folders list it. */
  permission: PermissionInfo;
  who: string;
  /** In a fixed order: expired, expiring, deleted, link, direct-extra, tool-extra, missing-from-month. */
  flags: FlagKind[];
  /**
   * A link open to anyone, on the target itself. Every target checked holds finance data, so it goes above every
   * other item. A month folder missing the other month folders' link isn't open, so it isn't marked.
   */
  openToAnyone: boolean;
  /** The other targets read that the same permission reaches, folded into this problem. */
  reaches: SharingPlaceRef[];
}

export interface SharingProblems {
  problems: SharingProblem[];
  /** Every target the check read: only lines on these may be raised or closed. */
  read: SharingPlaceRef[];
}

const FLAG_ORDER: readonly FlagKind[] = [
  "expired",
  "expiring",
  "deleted",
  "link",
  "direct-extra",
  "tool-extra",
  "missing-from-month",
];

/**
 * Facts about the permission itself, wherever it reaches: raised once, where it's given. A person on the
 * Tool folder (`tool-extra`) is raised once there too, reaching the tool spreadsheet and the log. The other flags
 * (`direct-extra`, `missing-from-month`) are about one target and stay on it.
 */
const FOLDED: Partial<Record<FlagKind, "fact" | "tool">> = {
  expired: "fact",
  expiring: "fact",
  deleted: "fact",
  link: "fact",
  "tool-extra": "tool",
};

/**
 * Which target kinds may sit inside which, so an inherited permission can be put on the grant it comes from. The
 * finance sheet and production's Tool folder needn't sit in the year folder, so it holds neither; the test copy's
 * Tool folder sits in the test folder (docs/architecture.md, the Tool folder).
 */
const HOLDS: Partial<Record<TargetKind, readonly TargetKind[]>> = {
  drive: [
    "spreadsheet",
    "year",
    "test-folder",
    "month",
    "inbox",
    "bank-statements",
    "tool-folder",
    "tool-spreadsheet",
    "log",
  ],
  year: ["month", "inbox", "bank-statements"],
  "test-folder": ["month", "inbox", "bank-statements", "tool-folder", "tool-spreadsheet", "log"],
  "tool-folder": ["tool-spreadsheet", "log"],
};

/** Higher up first: a fact is put on the highest target where it's given. */
const RANK: Partial<Record<TargetKind, number>> = { drive: 0, year: 1, "test-folder": 1, "tool-folder": 2 };
const rank = (kind: TargetKind) => RANK[kind] ?? 3;

function ref(t: SharingTarget): SharingPlaceRef {
  return { id: t.id, kind: t.kind, label: t.label };
}

export function sharingProblems(targets: readonly SharingTarget[], flags: readonly SharingFlag[]): SharingProblems {
  const byId = new Map(targets.map((t) => [t.id, t]));
  const order = new Map(targets.map((t, i) => [t.id, i]));
  /** The permission as this target lists it, if it does. */
  const listed = (targetId: string, permissionId: string): PermissionInfo | undefined =>
    byId.get(targetId)?.permissions.find((p) => p.id === permissionId);
  /**
   * The permission on this target, or, for a person missing from it, as the other targets of its kind list it (the
   * other month folders), not as the first place read does.
   */
  const permissionFor = (targetId: string, permissionId: string): PermissionInfo | undefined => {
    const kind = byId.get(targetId)?.kind;
    return (
      listed(targetId, permissionId) ??
      targets
        .filter((t) => t.kind === kind)
        .flatMap((t) => t.permissions)
        .find((p) => p.id === permissionId)
    );
  };
  const higher = (a: SharingTarget, b: SharingTarget) =>
    rank(a.kind) - rank(b.kind) || order.get(a.id)! - order.get(b.id)!;

  // Where each folded flag goes: the targets in its group (same class, same permission) that may hold it.
  const groups = new Map<string, SharingTarget[]>();
  for (const f of flags) {
    const cls = FOLDED[f.kind];
    const target = byId.get(f.targetId);
    if (!cls || !target) continue;
    const key = `${cls}|${f.permissionId}`;
    const group = groups.get(key) ?? [];
    if (!group.includes(target)) group.push(target);
    groups.set(key, group);
  }
  const home = (f: SharingFlag, target: SharingTarget): SharingTarget => {
    const cls = FOLDED[f.kind];
    const own = permissionFor(target.id, f.permissionId);
    if (!cls || !own?.inherited) return target;
    const holders = groups
      .get(`${cls}|${f.permissionId}`)!
      .filter((h) => h !== target && (HOLDS[h.kind] ?? []).includes(target.kind));
    const direct = holders.filter((h) => permissionFor(h.id, f.permissionId)?.inherited === false);
    const from = direct.length > 0 ? direct : holders;
    return from.sort(higher)[0] ?? target;
  };

  const problems = new Map<string, SharingProblem>();
  for (const f of flags) {
    const flagged = byId.get(f.targetId);
    if (!flagged) continue;
    const target = home(f, flagged);
    const permission = permissionFor(target.id, f.permissionId);
    if (!permission) continue;
    const key = `${target.id}|${f.permissionId}`;
    let problem = problems.get(key);
    if (!problem) {
      problem = {
        target: ref(target),
        permissionId: f.permissionId,
        permission,
        who: f.who,
        flags: [],
        // A folder missing the other month folders' link isn't itself open to anyone.
        openToAnyone: permission.type === "anyone" && listed(target.id, f.permissionId) !== undefined,
        reaches: [],
      };
      problems.set(key, problem);
    }
    if (!problem.flags.includes(f.kind)) problem.flags.push(f.kind);
    if (target !== flagged && !problem.reaches.some((r) => r.id === flagged.id)) problem.reaches.push(ref(flagged));
  }

  const list = [...problems.values()];
  for (const p of list) {
    p.flags.sort((a, b) => FLAG_ORDER.indexOf(a) - FLAG_ORDER.indexOf(b));
    p.reaches.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }
  list.sort((a, b) => order.get(a.target.id)! - order.get(b.target.id)!);
  return { problems: list, read: targets.map(ref) };
}
