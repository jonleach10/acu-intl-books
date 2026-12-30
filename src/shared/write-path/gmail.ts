// The logged Gmail. `withLog`'s `openGmail` returns a Gmail whose reads pass straight through and
// whose label changes are logged first:
// - `modifyLabels` is one `label` row: What the message ID, From the label names removed, To the names added.
//   Names come from a memo of label ID to name, learned from the run's `labelId` and `ensureLabel` calls; INBOX and
//   UNREAD are their own names, and an ID the run never named stands as itself;
// - `ensureLabel` on a missing label is a `label` row with no message, To its name; on one that exists,
//   nothing. Undo keeps that row, as it keeps `folder made`: there is nothing to reverse.
// Gmail is never sent from and nothing is deleted: only labels change.

import type { LogEntry } from "../log/format";
import type { GmailPorts } from "../ports";
import type { PathLog } from "./changes";

/** Each Gmail method's place on the path: logged first, or passed through. A new method needs a decision. */
export const GMAIL_METHODS = {
  labelId: "read",
  listMessageIds: "read",
  getMessage: "read",
  getAttachment: "read",
  getLabelIds: "read",
  ensureLabel: "write",
  modifyLabels: "write",
} as const satisfies Record<keyof GmailPorts, "read" | "write">;

export const LABEL_MADE_WHY = "A label this run needs didn't exist yet";

export function loggedGmail(inner: GmailPorts, log: PathLog): GmailPorts {
  const names = new Map<string, string>([
    ["INBOX", "INBOX"],
    ["UNREAD", "UNREAD"],
  ]);
  const nameOf = (id: string): string => names.get(id) ?? id;

  const row = async (fields: Partial<LogEntry>, why?: string): Promise<void> => {
    const change = log.change();
    const { undoes } = change;
    await log.append([
      { ...log.base(), kind: "label", where: "Gmail", why: why ?? change.why, change: change.id(), undoes, ...fields },
    ]);
  };

  return {
    labelId: async (name) => {
      const id = await inner.labelId(name);
      if (id !== null) names.set(id, name);
      return id;
    },
    listMessageIds: (opts) => inner.listMessageIds(opts),
    getMessage: (id) => inner.getMessage(id),
    getAttachment: (messageId, attachmentId) => inner.getAttachment(messageId, attachmentId),
    getLabelIds: (id) => inner.getLabelIds(id),

    async ensureLabel(name) {
      const existing = await inner.labelId(name);
      if (existing !== null) {
        names.set(existing, name);
        return existing;
      }
      await row({ to: name }, LABEL_MADE_WHY);
      const id = await inner.ensureLabel(name);
      names.set(id, name);
      return id;
    },

    async modifyLabels(messageId, change) {
      await row({
        what: { id: messageId },
        from: change.remove.map(nameOf).join(", "),
        to: change.add.map(nameOf).join(", "),
      });
      return inner.modifyLabels(messageId, change);
    },
  };
}
