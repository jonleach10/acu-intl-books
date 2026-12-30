// Pure rules for the sharing check: takes who can open each folder and today, returns what looks wrong.
// No Google calls here; the caller reads the permissions.

import type { PermissionInfo } from "../../shared/google/drive";

/** A permission that ends within this many days is flagged. */
export const EXPIRY_WARNING_DAYS = 14;
/** The month-folder comparison needs enough folders to say what "everyone else has". */
const MIN_MONTHS_TO_COMPARE = 3;

/**
 * What a target is. `test-folder` stands in for `year` on the test copy (the year folder is production's own).
 * `tool-folder`, `tool-spreadsheet` and `log` (the year's log, in the Tool folder) are open only to the admin and
 * support.
 */
export type TargetKind =
  | "drive"
  | "spreadsheet"
  | "year"
  | "test-folder"
  | "month"
  | "inbox"
  | "bank-statements"
  | "tool-folder"
  | "tool-spreadsheet"
  | "log";

/** Where direct access by someone outside the shared drive is flagged. Bank statements is shared like the finance folders (ADR 0002). */
const DIRECT_WATCHED: ReadonlySet<TargetKind> = new Set(["month", "spreadsheet", "inbox", "bank-statements"]);

/** Open only to the admin and support. */
export const TOOL_KINDS: ReadonlySet<TargetKind> = new Set(["tool-folder", "tool-spreadsheet", "log"]);

export interface SharingTarget {
  kind: TargetKind;
  /** The folder's, spreadsheet's or shared drive's ID. */
  id: string;
  label: string;
  permissions: PermissionInfo[];
}

export type FlagKind =
  "expired" | "expiring" | "deleted" | "link" | "direct-extra" | "tool-extra" | "missing-from-month";

export interface SharingFlag {
  kind: FlagKind;
  /** The target's label. */
  target: string;
  targetId: string;
  /**
   * The flagged permission's ID. For `missing-from-month`, the person's permission on the other month folders:
   * Drive gives one account the same permission ID on every file.
   */
  permissionId: string;
  who: string;
  message: string;
}

/** Who a permission is for, in words. */
export function describeWho(p: PermissionInfo): string {
  if (p.type === "anyone") return "anyone with the link";
  if (p.type === "domain") return `everyone at ${p.domain ?? "(unknown domain)"}`;
  return p.emailAddress ?? p.displayName ?? p.id;
}

/** The same person or group gets the same key on every folder. */
function identity(p: PermissionInfo): string {
  if (p.type === "anyone") return "anyone";
  if (p.type === "domain") return `domain:${(p.domain ?? "").toLowerCase()}`;
  return `${p.type}:${(p.emailAddress ?? p.id).toLowerCase()}`;
}

export interface SharingCheck {
  flags: SharingFlag[];
  /** False when no admin or support address was given, so nobody on the Tool folder was flagged as tool-extra. */
  toolPeopleChecked: boolean;
}

/**
 * The rules over every target read. `allowed` holds the email addresses that may open the Tool folder, the tool
 * spreadsheet and the log: the admin's and support's. Anyone else there is `tool-extra`, inherited or given
 * directly. With `allowed` empty that rule is off, and the result says so.
 */
export function checkSharing(targets: readonly SharingTarget[], now: Date, allowed: readonly string[]): SharingCheck {
  return { flags: findSharingFlags(targets, now, allowed), toolPeopleChecked: allowed.length > 0 };
}

export function findSharingFlags(
  targets: readonly SharingTarget[],
  now: Date,
  allowed: readonly string[] = [],
): SharingFlag[] {
  const flags: SharingFlag[] = [];
  const allowedIds = new Set(allowed.map((email) => email.toLowerCase()));
  const isAllowed = (p: PermissionInfo) =>
    (p.type === "user" || p.type === "group") &&
    p.emailAddress !== undefined &&
    allowedIds.has(p.emailAddress.toLowerCase());
  const add = (kind: FlagKind, t: SharingTarget, p: PermissionInfo, message: string) =>
    flags.push({ kind, target: t.label, targetId: t.id, permissionId: p.id, who: describeWho(p), message });

  const limit = now.getTime() + EXPIRY_WARNING_DAYS * 24 * 60 * 60 * 1000;
  const members = new Set(targets.filter((t) => t.kind === "drive").flatMap((t) => t.permissions.map(identity)));

  for (const t of targets) {
    for (const p of t.permissions) {
      if (p.expirationTime) {
        const ends = new Date(p.expirationTime).getTime();
        if (ends <= now.getTime()) add("expired", t, p, `expired ${p.expirationTime}`);
        else if (ends <= limit) add("expiring", t, p, `expires ${p.expirationTime}`);
      }
      if (p.deleted) add("deleted", t, p, "the account no longer exists");
      if (p.type === "anyone") add("link", t, p, `${p.role} for anyone with the link`);
      if (DIRECT_WATCHED.has(t.kind) && !p.inherited && !members.has(identity(p))) {
        add("direct-extra", t, p, `${p.role}, given directly; not a member of the shared drive`);
      }
      if (TOOL_KINDS.has(t.kind) && allowedIds.size > 0 && p.type !== "anyone" && !isAllowed(p)) {
        const given = p.inherited ? "inherited" : "given directly";
        add("tool-extra", t, p, `${p.role}, ${given}; only the admin and support should have access`);
      }
    }
  }

  const months = targets.filter((t) => t.kind === "month");
  if (months.length >= MIN_MONTHS_TO_COMPARE) {
    const sets = months.map((m) => new Map(m.permissions.map((p) => [identity(p), p])));
    months.forEach((m, i) => {
      const others = sets.filter((_, j) => j !== i);
      for (const [key, p] of others[0]!) {
        if (others.every((s) => s.has(key)) && !sets[i]!.has(key)) {
          add("missing-from-month", m, p, "every other month folder has this person; this one does not");
        }
      }
    });
  }
  return flags;
}
