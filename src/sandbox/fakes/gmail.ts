// In-memory Gmail fake: a GmailPort for receipts-inbox pull-email and the label port label-email uses.

import type { Gmail } from "../../shared/google/gmail";
import type { GmailPart } from "../../tools/receipts-inbox/email";
import type { GmailPort } from "../../tools/receipts-inbox/pull-email";

/** Gmail's system labels, whose ids are their names. */
const INBOX = "INBOX";
const UNREAD = "UNREAD";

type LabelPort = Pick<Gmail, "labelId" | "listMessageIds" | "getLabelIds" | "ensureLabel" | "modifyLabels">;

/**
 * Fake Gmail: messages by id, each with a payload and its attachments, as bytes or as text a test writes
 * (taken as UTF-8); a label lists some ids, and its id is "label:<name>". `inbox` and `unread` hold the
 * messages in the Inbox and the unread ones, which a search "in:inbox" or "is:unread" inside a label reads
 * and modifyLabels changes through INBOX and UNREAD. Without a label, a search answers from `queries`.
 */
export class FakeGmail implements GmailPort, LabelPort {
  messages = new Map<string, { payload: GmailPart; attachments: Record<string, string | Uint8Array> }>();
  labels = new Map<string, string[]>();
  queries = new Map<string, string[]>();
  inbox = new Set<string>();
  unread = new Set<string>();
  failMessage: string | null = null;
  listError: Error | null = null;
  fetched: string[] = [];
  /** Every modifyLabels call, by label id, in order. */
  modified: { messageId: string; add: string[]; remove: string[] }[] = [];
  /** Labels ensureLabel made. */
  created: string[] = [];

  async labelId(name: string): Promise<string | null> {
    return this.labels.has(name) ? `label:${name}` : null;
  }

  /** A copy of the ids, as Gmail's list is a snapshot: a later label change doesn't reach it. */
  async listMessageIds(opts: { labelId?: string; query?: string }): Promise<string[]> {
    if (this.listError) throw this.listError;
    if (!opts.labelId) return [...(this.queries.get(opts.query ?? "") ?? [])];
    const ids = this.labels.get(opts.labelId.replace(/^label:/, "")) ?? [];
    if (opts.query === undefined) return [...ids];
    if (opts.query === "in:inbox") return ids.filter((id) => this.inbox.has(id));
    if (opts.query === "is:unread") return ids.filter((id) => this.unread.has(id));
    throw new Error(`The fake Gmail doesn't search "${opts.query}" inside a label`);
  }

  async getMessage(id: string): Promise<GmailPart> {
    if (id === this.failMessage) throw new Error("Gmail is down");
    return this.messages.get(id)!.payload;
  }

  async getAttachment(messageId: string, attachmentId: string): Promise<Buffer> {
    this.fetched.push(`${messageId}/${attachmentId}`);
    const attachment = this.messages.get(messageId)!.attachments[attachmentId]!;
    return typeof attachment === "string" ? Buffer.from(attachment, "utf8") : Buffer.from(attachment);
  }

  /** The message's label ids: its labels, then INBOX and UNREAD when they apply. */
  async getLabelIds(id: string): Promise<string[]> {
    const labels = [...this.labels].filter(([, ids]) => ids.includes(id)).map(([name]) => `label:${name}`);
    return [...labels, ...(this.inbox.has(id) ? [INBOX] : []), ...(this.unread.has(id) ? [UNREAD] : [])];
  }

  async ensureLabel(name: string): Promise<string> {
    if (!this.labels.has(name)) {
      this.labels.set(name, []);
      this.created.push(name);
    }
    return `label:${name}`;
  }

  /** Adds and removes labels by id. Nothing is deleted or sent: only labels change. */
  async modifyLabels(messageId: string, change: { add: string[]; remove: string[] }): Promise<void> {
    this.modified.push({ messageId, add: [...change.add], remove: [...change.remove] });
    for (const id of change.add) this.setLabel(messageId, id, true);
    for (const id of change.remove) this.setLabel(messageId, id, false);
  }

  private setLabel(messageId: string, labelId: string, on: boolean): void {
    const system = labelId === INBOX ? this.inbox : labelId === UNREAD ? this.unread : null;
    if (system) {
      if (on) system.add(messageId);
      else system.delete(messageId);
      return;
    }
    const name = labelId.replace(/^label:/, "");
    const ids = this.labels.get(name);
    if (!ids) throw new Error(`The fake Gmail has no label ${labelId}`);
    if (on && !ids.includes(messageId)) ids.push(messageId);
    if (!on)
      this.labels.set(
        name,
        ids.filter((id) => id !== messageId),
      );
  }
}
