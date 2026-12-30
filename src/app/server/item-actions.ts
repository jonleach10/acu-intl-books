// What the admin can do to a needs-attention item: label it, dismiss it, reopen it. Each is one single action
// (single-action.ts): Settings are read again, no run may be going, and the item is found again by its key and looked at
// before anything is logged or written. It writes only to the Needs attention tab, through the store. One thing goes
// further: reopening an item that a change closed undoes that change (undo.ts), so it writes wherever the change did.

import { parseKey, keyTextOf } from "../../shared/items/key";
import { KINDS } from "../../shared/items/kinds";
import {
  addedNow,
  type ItemLine,
  ITEMS_TAB,
  newestByKey,
  newLine,
  type LineToWrite,
  stateOf,
  type StoredLine,
} from "../../shared/items/line";
import { ItemLineRefused, ItemReader, ItemStore, type LineAction, NoItemsTab } from "../../shared/items/store";
import { localIso } from "../../shared/run-lock/record";
import type { ItemDetail, ItemView } from "../api";
import { type ItemReads, readItem } from "./item-answers";
import type { Click } from "./problems";
import { type ActionApp, type ActionResult, CELL_CHANGED, type SeenAt, singleAction } from "./single-action";
import { isTypedIn, LINE_TWICE, TYPED_IN_ITS_LINE } from "./stored-items";
import { type PlannedUndo, planTarget, seenIn, UNDO_CHANGED, undoNow } from "./undo";
import type { Refusal, ReadWork } from "./work-ports";

/** `seen` stands for the item as the screen showed it (`ItemDetail.seen`). */
export type ItemAction = { seen: string } &
  /** "" takes the label off. */
  (
    | { do: "label"; label: string }
    | { do: "dismiss"; because: string }
    /** `digest`: of the undo the admin was shown, for an item that a change closed. */
    | { do: "reopen"; digest?: string }
  );

export const ITEM_GONE = "This item is no longer open.";
export const NOT_A_LABEL = "That isn't one of the labels in Settings.";
export const CANT_DISMISS = "An item of this kind can't be dismissed. It closes once it's dealt with.";
export const NEEDS_A_REASON = "Say why you're dismissing it.";
const LONGEST_REASON = 500;
export const REASON_TOO_LONG = `Say why in ${LONGEST_REASON} characters or fewer.`;
export const NO_CLOSING_CHANGE =
  "The log doesn't hold the change that closed this item, so it can't be reopened here. Call support.";
export const REOPEN_UNDOES = "Reopening this item undoes the change that closed it. Here is what that puts back.";
/** Then why, as undo says it of a change it keeps. */
export const CANT_REOPEN = "This item can't be reopened.";

/** What a checked action writes: a new line, something done to lines that are there, or the undo of what closed one. */
type Plan =
  | { add: Omit<LineToWrite, "added"> }
  | { lines: StoredLine[]; as: (by: { at: string; person: string; change: string }) => LineAction }
  | { undo: PlannedUndo };

/**
 * `changed`: another Mac, or a person in the sheet, was there between the check and the write. Nothing was written.
 * `missed`: what the undo of the change that closed it asked for and Google didn't show afterwards, in words.
 */
type Written = "saved" | "changed" | { missed: string[] };

const WHY: Record<ItemAction["do"], string> = {
  label: "The admin labelled an item",
  dismiss: "The admin dismissed an item",
  reopen: "The admin reopened an item",
};
const CLICK: Record<ItemAction["do"], Click> = {
  label: "Labelling an item",
  dismiss: "Dismissing an item",
  reopen: "Reopening an item",
};

/** Carries out the action, and gives the answer for the screen that asked. It never throws. */
export function actOnItem(app: ActionApp, id: string, action: ItemAction): Promise<ActionResult<Written>> {
  const why = action.do === "label" && action.label === "" ? "The admin took an item's label off" : WHY[action.do];
  return singleAction<Plan, Written>(app, {
    why,
    click: CLICK[action.do],
    opens: [ITEMS_TAB],
    check: async (work) => {
      // The tab is read once: the item, the cells to change and what they show all come from that. The store finds each
      // line again by its Key and Added just before it writes, and refuses one that changed since.
      const tool = await work.ports.openSheets(work.targets.tool);
      const reader = new ItemReader({
        listTabs: () => tool.listTabs(),
        readCells: (tab) => work.look("Tool spreadsheet", tab),
      });
      let lines: ItemLine[];
      try {
        lines = await reader.read();
      } catch (err) {
        if (err instanceof NoItemsTab) return refused(422, err.message);
        throw err;
      }
      const item = await readItem(readsOf(work, lines), id, work.itemLabels);
      const plan = item === null ? refused(404, ITEM_GONE) : planOf(id, item, action, lines);
      if ("refuse" in plan) return plan;
      if ("add" in plan) return { go: plan, seen: [] };
      if ("closedBy" in plan) return undoOf(plan.closedBy, action.do === "reopen" ? action.digest : undefined, work);
      // Made-up values: which cells change is the same whatever the time, the person and the Change will be.
      const asked = plan.as({ at: localIso(new Date(0), 0), person: "?", change: "?" });
      const seen: SeenAt[] = [];
      try {
        for (const line of plan.lines) {
          for (const cell of await reader.cellsOf(line, asked)) seen.push({ ...cell, where: "Tool spreadsheet" });
        }
      } catch (err) {
        if (!(err instanceof ItemLineRefused)) throw err;
        // Reading it again would show the same.
        if (err.reason === "two alike") return refused(422, LINE_TWICE);
        // The line can't take the action as the tab has it, though the item seemed to offer it: the route reads it again.
        return refused(409, CELL_CHANGED, { changed: [] });
      }
      return { go: plan, seen };
    },
    write: async (work, plan) => {
      if ("undo" in plan) {
        // The line's closing cells are part of the change, so it reopens with the rest.
        const done = await undoNow(work, plan.undo);
        if (done === null) return "changed";
        return done.missed.length === 0 ? "saved" : { missed: done.missed };
      }
      const { ports, targets, overwrite, person } = work;
      const store = await ItemStore.open(ports, targets.tool);
      const now = ports.now();
      const offset = -now.getTimezoneOffset();
      const at = localIso(now, offset);
      return ports.under(
        "item",
        why,
        async (changeId): Promise<Written> => {
          if ("add" in plan) {
            const { there } = await store.add([{ ...plan.add, added: addedNow(now, offset) }]);
            return there.length === 0 ? "saved" : "changed";
          }
          try {
            await store.act(plan.lines, plan.as({ at, person, change: action.do === "dismiss" ? changeId() : "" }));
            return "saved";
          } catch (err) {
            if (err instanceof ItemLineRefused) return "changed";
            throw err;
          }
        },
        overwrite,
      );
    },
  });
}

/**
 * The undo of the change that closed an item, whole: a filing is taken back with the item it closed. So the admin is shown
 * it first: without the digest of what it is now, the answer is a refusal that has it. Refused too, with the reason, when
 * undo would keep the change.
 */
async function undoOf(
  change: string,
  digest: string | undefined,
  work: ReadWork,
): Promise<{ go: Plan; seen: readonly SeenAt[] } | { refuse: Refusal }> {
  const planned = change === "" ? null : await planTarget(work, { of: "change", id: change });
  if (planned === null) return refused(409, NO_CLOSING_CHANGE);
  const { undo, kept } = planned.plan;
  if (undo.some((c) => c.id === change)) {
    if (planned.preview.digest === digest) return { go: { undo: planned }, seen: seenIn(planned) };
    return refused(409, digest === undefined ? REOPEN_UNDOES : UNDO_CHANGED, { undo: planned.preview });
  }
  const why = planned.preview.kept[kept.findIndex((k) => k.change.id === change)]?.because;
  return refused(409, why === undefined ? NO_CLOSING_CHANGE : `${CANT_REOPEN} ${why}.`);
}

/** What to write for the item as it is now, or why not. `closedBy` is the change to undo, "" when the line names none. */
function planOf(
  id: string,
  detail: ItemDetail,
  action: ItemAction,
  lines: readonly ItemLine[],
): Exclude<Plan, { undo: PlannedUndo }> | { closedBy: string } | { refuse: Refusal } {
  const { item, offers } = detail;
  const open = isOpen(item);
  const newest = newestByKey(lines);
  const lineOf = (itemId: string | null): StoredLine | undefined =>
    itemId === null ? undefined : newest.get(keyTextOf(itemId) ?? "");
  const changed = refused(409, CELL_CHANGED, { item: detail });
  if (action.seen !== detail.seen) return changed;

  switch (action.do) {
    case "label": {
      if (!open) return changed;
      if (action.label !== "" && !detail.labels.includes(action.label)) return refused(422, NOT_A_LABEL);
      const label: Extract<Plan, { lines: unknown }>["as"] = () => ({ do: "label", label: action.label });
      // A bank line shows one label, whichever of its items has it, so it has one: when two of them do, both change.
      // Otherwise taking off the one that shows would bring out the other.
      const openLines = [item.id, ...item.also.map((a) => a.id)]
        .map(lineOf)
        .filter((l): l is StoredLine => l !== undefined && stateOf(l) === "open");
      const labelled = openLines.filter((l) => l.label.trim() !== "");
      if (labelled.length > 0) return { lines: labelled, as: label };
      const own = lineOf(id);
      if (own !== undefined && stateOf(own) === "open") return { lines: [own], as: label };
      // A live item can't be dismissed, so a person marked its line so by hand, and the store adds no line over that.
      if (own !== undefined && stateOf(own) === "dismissed") return refused(422, TYPED_IN_ITS_LINE);
      return action.label === "" ? { lines: [], as: label } : { add: labelLine(id, item, action.label) };
    }
    case "dismiss": {
      const spec = KINDS.get(parseKey(keyTextOf(id)!)!.kind)!;
      if (!spec.dismissable) return refused(422, CANT_DISMISS);
      const because = action.because.replace(/\s+/g, " ").trim();
      // Characters that show as nothing are no reason either.
      if (because.replace(/[\p{C}\p{Default_Ignorable_Code_Point}\s\u2800]/gu, "") === "")
        return refused(422, NEEDS_A_REASON);
      if (because.length > LONGEST_REASON) return refused(422, REASON_TOO_LONG);
      const line = lineOf(id);
      if (!open || line === undefined) return changed;
      if (isTypedIn(line)) return refused(422, TYPED_IN_ITS_LINE);
      return {
        lines: [line],
        as: ({ at, person, change }) => ({ do: "dismiss", because, at, by: { person }, change }),
      };
    }
    case "reopen": {
      const line = lineOf(id);
      if (item.state === "closed") return { closedBy: line?.change.trim() ?? "" };
      if (!offers.reopen || line === undefined) return changed;
      return { lines: [line], as: () => ({ do: "reopen" }) };
    }
  }
}

/** A live item's first line, which only carries its label: its cause is read from the sheet each time. */
function labelLine(id: string, item: ItemView, label: string): Omit<LineToWrite, "added"> {
  const { month, what, where } = item;
  const key = parseKey(keyTextOf(id)!)!;
  return {
    ...newLine(
      { key, month: month && { year: month.year, month: month.month }, what, where, waitFrom: null, holds: null },
      "",
    ),
    label,
  };
}

function isOpen(item: ItemDetail["item"]): item is ItemView {
  return item.state === "waiting" || item.state === "needs-you";
}

/** The item is read as `GET /api/items/:id` reads it, from the lines just read, so the two can't disagree. */
function readsOf({ sheets, program, ports }: ReadWork, lines: ItemLine[]): ItemReads {
  return {
    sheets: async () => sheets,
    stored: async () => ({ lines, missing: null, unread: false }),
    now: ports.now(),
    program,
  };
}

function refused(status: Refusal["status"], error: string, more: object = {}): { refuse: Refusal } {
  return { refuse: { status, body: { error, ...more } } };
}
