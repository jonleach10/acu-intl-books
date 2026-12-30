// Who can open the demo program's places, for the sandbox's sharing check. Made up: accounts at
// example.org, and the same for every seed. The admin and support are the shared drive's members, so every place
// inherits them; on top of that, four planted problems, each given directly on one place: a link open to anyone on
// the latest month folder, an outsider on the receipts inbox, access to the finance sheet that ends within the
// check's 14 days, and someone on the Tool folder who isn't the admin or support.

import type { PermissionInfo } from "../../shared/google/drive";

/** The demo admin's account: fakePorts' signed-in person. */
export const DEMO_ADMIN_EMAIL = "admin@example.org";

/** Where a grant is given, by what the place is: the run looks up its ID. */
export type DemoSharingPlace = "drive" | "finance-sheet" | "latest-month" | "inbox" | "tool-folder";

export interface DemoGrant {
  on: DemoSharingPlace;
  /** As given on that place: never inherited there. */
  permission: PermissionInfo;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function person(email: string, role: string, extra: Partial<PermissionInfo> = {}): PermissionInfo {
  const name = email.split("@")[0]!;
  return { id: `perm-${name}`, type: "user", role, deleted: false, inherited: false, emailAddress: email, ...extra };
}

/** The demo's grants. `now` is the run's clock, which the expiring access counts from. */
export function demoSharing(supportEmail: string, now: Date): DemoGrant[] {
  return [
    { on: "drive", permission: person(DEMO_ADMIN_EMAIL, "organizer") },
    { on: "drive", permission: person(supportEmail, "organizer") },
    {
      on: "latest-month",
      permission: { id: "anyoneWithLink", type: "anyone", role: "reader", deleted: false, inherited: false },
    },
    { on: "inbox", permission: person("guest@example.org", "writer") },
    {
      on: "finance-sheet",
      permission: person("reviewer@example.org", "reader", {
        expirationTime: new Date(now.getTime() + 6 * DAY_MS).toISOString(),
      }),
    },
    { on: "tool-folder", permission: person("helper@example.org", "reader") },
  ];
}
