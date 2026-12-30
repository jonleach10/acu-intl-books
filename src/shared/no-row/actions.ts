// A receipt with no row: the actions kind 2's panel offers, as a registry. Pure. Cash
// Receipt comes in through `extra`, into its fixed slot. All are shown
// in a fixed order. Copy of a Filed Receipt is preselected when Holds names the row it copies,
// Cash Receipt when Holds says cash and it has been added, and Wait for the Bank otherwise.
// Nothing files or moves on selection: each action's own button does.

export const NO_ROW_ORDER = [
  "wait",
  "cash-receipt",
  "personal-card",
  "not-business",
  "pick-row",
  "copy",
  "part",
] as const;
export type NoRowActionId = (typeof NO_ROW_ORDER)[number];

/** Kind 2's Holds as decoded from the item. Local; the caller passes its decoded Holds, which has this shape. */
export interface NoRowHolds {
  cash?: true;
  /** The filed row this scan copies, as an item's row subject. */
  copyOf?: string;
}

export interface NoRowContext {
  holds: NoRowHolds;
  /** Rows Pick a Row may name: `targetRows`' count. */
  rowsToPick: number;
  /** Filled rows whose receipt is a Drive file: the rows Copy of a Filed Receipt could name. */
  filledRowsWithFile: number;
  /** Other scans waiting in the inbox: `joinCandidates`' count. */
  otherWaitingScans: number;
}

export type Availability = { ok: true } | { ok: false; why: string };

export interface NoRowAction {
  id: NoRowActionId;
  preselect(ctx: NoRowContext): boolean;
  available(ctx: NoRowContext): Availability;
}

const OK: Availability = { ok: true };
const never = (): boolean => false;
const always = (): Availability => OK;

const BUILT_IN: readonly NoRowAction[] = [
  { id: "wait", preselect: never, available: always },
  { id: "personal-card", preselect: never, available: always }, // its button checks the card's digits
  { id: "not-business", preselect: never, available: always },
  {
    id: "pick-row",
    preselect: never,
    available: (ctx) => (ctx.rowsToPick > 0 ? OK : { ok: false, why: "No bank line is open to pick." }),
  },
  {
    id: "copy",
    preselect: (ctx) => ctx.holds.copyOf !== undefined,
    available: (ctx) =>
      ctx.holds.copyOf !== undefined || ctx.filledRowsWithFile > 0
        ? OK
        : { ok: false, why: "No bank line has a filed receipt yet." },
  },
  {
    id: "part",
    preselect: never,
    available: (ctx) => (ctx.otherWaitingScans > 0 ? OK : { ok: false, why: "No other scan is waiting in the inbox." }),
  },
];

/** The actions in NO_ROW_ORDER: the six built in and any `extra` (the Cash Receipt) in its slot. Throws on an unknown or taken id. */
export function noRowActions(extra: readonly NoRowAction[] = []): NoRowAction[] {
  const byId = new Map<NoRowActionId, NoRowAction>(BUILT_IN.map((a) => [a.id, a]));
  for (const action of extra) {
    if (!(NO_ROW_ORDER as readonly string[]).includes(action.id))
      throw new Error(`No slot for the action "${action.id}"`);
    if (byId.has(action.id)) throw new Error(`The action "${action.id}" is already registered`);
    byId.set(action.id, action);
  }
  return NO_ROW_ORDER.flatMap((id) => byId.get(id) ?? []);
}

/** Copy of a Filed Receipt, then Cash Receipt, when present and preselecting; else Wait for the Bank. */
export function preselected(actions: readonly NoRowAction[], ctx: NoRowContext): NoRowActionId {
  for (const id of ["copy", "cash-receipt"] as const) if (actions.find((a) => a.id === id)?.preselect(ctx)) return id;
  return "wait";
}
