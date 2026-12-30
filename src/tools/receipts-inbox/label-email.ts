// The receipts-inbox `label-email` run: once a decision has been made on every document of a Gmail
// message, it moves from "To process" to "Processed/Filed" (at least one document was filed) or
// "Processed/Discarded" (reviewed, not for the sheet), and out of the Inbox, as Gmail's "Move to" does. A
// document that is a copy of a receipt already on the sheet counts as filed. An open email with an unreadable
// document moves out of the Inbox to "Needs attention/Unreadable", so it is easy to find; the label comes off
// once no document is unreadable.
// An email that carries a Processed label but still sits in the Inbox (labelled before this rule, or by
// hand) is moved out too. A message with a document still open is left alone.
// An email whose documents were paid with a personal card (none filed) goes to "Processed/Personal card" and is
// marked read. The only Gmail writes are label changes, INBOX and UNREAD included: never delete or
// send, and only a personal-card email is marked read.
// planLabels is pure; runLabelEmail does the Gmail calls through a narrow port, so tests drive it with a fake.

import { AuthError } from "../../shared/google-errors";
import type { Gmail } from "../../shared/google/gmail";
import { type ChangeKeys, NO_KEYS } from "../../shared/write-path/changes";
import type { Manifest, ManifestEntry } from "./manifest";

export const TO_PROCESS_LABEL = "To process";
export const FILED_LABEL = "Processed/Filed";
export const DISCARDED_LABEL = "Processed/Discarded";
/** Decided, and paid with a personal card (no document filed): out of the Inbox and marked read. */
export const PERSONAL_LABEL = "Processed/Personal card";
/** Gmail's system label for an unread message; removing it marks the message read. */
export const UNREAD_LABEL = "UNREAD";
/** An open email with a document nobody could read: set aside out of the Inbox, so it is easy to find. */
export const UNREADABLE_LABEL = "Needs attention/Unreadable";
/** Gmail's system label for the Inbox; its id is its name. */
export const INBOX_LABEL = "INBOX";

export type LabelEmailGmail = Pick<Gmail, "labelId" | "listMessageIds" | "getLabelIds" | "ensureLabel" | "modifyLabels">;

export interface LabelPlan {
  messageId: string;
  /**
   * labelled: decided, labels change; skipped: already right; set-aside: open with an unreadable document, moved to
   * Needs attention/Unreadable; open: a document is still undecided (its Needs attention label comes off once none is unreadable).
   */
  state: "labelled" | "skipped" | "set-aside" | "open";
  /** The Processed label this email belongs under; null while it is open. */
  target: string | null;
  /** Label names to add and to remove. */
  add: string[];
  remove: string[];
  filed: number;
  discarded: number;
  /** Drive names of the undecided documents. */
  open: string[];
  /** Drive names of the open documents marked unreadable in the manifest. */
  unreadable: string[];
}

/** A document is decided once it is filed, a copy of a receipt already on the sheet, paid with a personal card, discarded or a duplicate of another scan. */
function isDecided(e: ManifestEntry): boolean {
  return isFiled(e) || e.personalCard !== undefined || e.discarded !== undefined || e.duplicateOf !== undefined;
}

/** Filed, or a copy of a receipt already on the sheet: either way the email's receipt is on the sheet. */
function isFiled(e: ManifestEntry): boolean {
  return e.status === "filed" || e.onSheet !== undefined;
}

/**
 * One plan per Gmail message in the manifest, in manifest order, then one per other message that carries a
 * Processed label and is still in the Inbox. `currentLabels` maps message id to its label names (INBOX included).
 * `waitingLabel` is the one that emails carry until they are decided.
 */
export function planLabels(
  manifest: Manifest,
  currentLabels: ReadonlyMap<string, ReadonlySet<string>>,
  waitingLabel = TO_PROCESS_LABEL,
): LabelPlan[] {
  const byMessage = groupByMessage(manifest);
  const fromManifest = [...byMessage].map(([messageId, entries]): LabelPlan => {
    const undecided = entries.filter((e) => !isDecided(e));
    const open = undecided.map((e) => e.driveName);
    const unreadable = undecided.filter((e) => e.read !== null && "unreadable" in e.read).map((e) => e.driveName);
    const filed = entries.filter(isFiled).length;
    const discarded = entries.length - filed - open.length;
    const has = currentLabels.get(messageId) ?? new Set<string>();
    if (open.length > 0) {
      if (unreadable.length === 0) {
        return { messageId, state: "open", target: null, add: [], remove: has.has(UNREADABLE_LABEL) ? [UNREADABLE_LABEL] : [], filed, discarded, open, unreadable };
      }
      const add = has.has(UNREADABLE_LABEL) ? [] : [UNREADABLE_LABEL];
      const remove = has.has(INBOX_LABEL) ? [INBOX_LABEL] : [];
      return { messageId, state: add.length === 0 && remove.length === 0 ? "open" : "set-aside", target: null, add, remove, filed, discarded, open, unreadable };
    }

    const target = filed > 0 ? FILED_LABEL : entries.some((e) => e.personalCard !== undefined) ? PERSONAL_LABEL : DISCARDED_LABEL;
    const wrong = [FILED_LABEL, PERSONAL_LABEL, DISCARDED_LABEL].filter((l) => l !== target);
    const add = has.has(target) ? [] : [target];
    const remove = [waitingLabel, ...wrong, UNREADABLE_LABEL, INBOX_LABEL, ...(target === PERSONAL_LABEL ? [UNREAD_LABEL] : [])].filter((l) => has.has(l));
    return { messageId, state: add.length === 0 && remove.length === 0 ? "skipped" : "labelled", target, add, remove, filed, discarded, open: [], unreadable: [] };
  });

  // Not in the manifest, so only the Inbox label changes: its Processed label says it was decided.
  const others = [...currentLabels].flatMap(([messageId, has]): LabelPlan[] => {
    if (byMessage.has(messageId) || !has.has(INBOX_LABEL)) return [];
    const target = [FILED_LABEL, PERSONAL_LABEL, DISCARDED_LABEL].find((l) => has.has(l)) ?? null;
    if (target === null) return [];
    return [{ messageId, state: "labelled", target, add: [], remove: [INBOX_LABEL], filed: 0, discarded: 0, open: [], unreadable: [] }];
  });
  return [...fromManifest, ...others];
}

/** The manifest's documents by Gmail message id, in manifest order; scans (no source) are left out. */
function groupByMessage(manifest: Manifest): Map<string, ManifestEntry[]> {
  const byMessage = new Map<string, ManifestEntry[]>();
  for (const e of manifest.entries) {
    if (e.source) byMessage.set(e.source.gmailMessageId, [...(byMessage.get(e.source.gmailMessageId) ?? []), e]);
  }
  return byMessage;
}

export interface LabelEmailPorts {
  gmail: LabelEmailGmail;
  log: (line: string) => void;
  /** Tells the log which label changes are one Change; `NO_KEYS` by default. */
  keys?: ChangeKeys;
  /** The run lock's: asked before each email's labels change. Once true, the emails left are neither changed nor listed. */
  shouldStop?: () => boolean;
}

export interface LabelEmailResult {
  dryRun: boolean;
  emails: LabelPlan[];
  /** Label names created because they did not exist yet; empty in a dry run. */
  created: string[];
  problems: string[];
}

export interface LabelEmailOptions {
  dryRun: boolean;
  manifest: Manifest;
  /** The label that emails carry until they are decided, as Settings name it; `TO_PROCESS_LABEL` when absent. */
  waitingLabel?: string;
  /** The message IDs of the only emails whose labels may change; every email when absent. */
  only?: ReadonlySet<string>;
}

export async function runLabelEmail(ports: LabelEmailPorts, opts: LabelEmailOptions): Promise<LabelEmailResult> {
  const { gmail, log } = ports;
  const { waitingLabel = TO_PROCESS_LABEL } = opts;
  const keys = ports.keys ?? NO_KEYS;
  const mayLabel = (messageId: string): boolean => opts.only?.has(messageId) ?? true;

  // Which messages carry which of the five labels now, and which of those are still in the Inbox or unread (listing
  // only these, not the whole Inbox). A label that does not exist yet is on no message.
  const ids = new Map<string, string>([
    [INBOX_LABEL, INBOX_LABEL],
    [UNREAD_LABEL, UNREAD_LABEL],
  ]);
  const current = new Map<string, Set<string>>();
  const mark = (messageId: string, name: string) => current.set(messageId, (current.get(messageId) ?? new Set()).add(name));
  for (const name of [waitingLabel, FILED_LABEL, PERSONAL_LABEL, DISCARDED_LABEL, UNREADABLE_LABEL]) {
    const id = await gmail.labelId(name);
    if (id === null) continue;
    ids.set(name, id);
    for (const messageId of await gmail.listMessageIds({ labelId: id })) mark(messageId, name);
    for (const messageId of await gmail.listMessageIds({ labelId: id, query: "in:inbox" })) mark(messageId, INBOX_LABEL);
    for (const messageId of await gmail.listMessageIds({ labelId: id, query: "is:unread" })) mark(messageId, UNREAD_LABEL);
  }

  // A decided or unreadable email with none of the five labels (pulled by a search) is in no listing: read its own labels.
  const problems: string[] = [];
  for (const [messageId, entries] of groupByMessage(opts.manifest)) {
    if (!mayLabel(messageId) || current.has(messageId) || !(entries.every(isDecided) || entries.some((e) => !isDecided(e) && e.read !== null && "unreadable" in e.read))) continue;
    try {
      const labelIds = await gmail.getLabelIds(messageId);
      for (const system of [INBOX_LABEL, UNREAD_LABEL]) if (labelIds.includes(system)) mark(messageId, system);
    } catch (err) {
      if (err instanceof AuthError) throw err;
      problems.push(`${messageId}: could not read its labels, so it is not moved out of the Inbox: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const emails = planLabels(opts.manifest, current, waitingLabel).filter((e) => mayLabel(e.messageId));
  const created: string[] = [];
  const idOf = async (name: string): Promise<string | null> => {
    if (ids.has(name)) return ids.get(name)!;
    if (opts.dryRun) return null;
    const id = await gmail.ensureLabel(name);
    ids.set(name, id);
    created.push(name);
    return id;
  };

  for (const [n, e] of emails.entries()) {
    if (e.state === "open" && e.add.length === 0 && e.remove.length === 0) {
      log(`${e.messageId}: left alone, still open: ${e.open.join(", ")}`);
    } else if (e.state === "skipped") {
      log(`${e.messageId}: already labelled ${e.target}, nothing to do`);
    } else if (opts.dryRun) {
      log(`${e.messageId}: would ${[e.add.length > 0 ? `add ${e.add.join(", ")}` : "", e.remove.length > 0 ? `remove ${e.remove.join(", ")}` : ""].filter(Boolean).join(" and ")} (${counts(e)})`);
    } else {
      if (ports.shouldStop?.()) {
        emails.length = n;
        break;
      }
      try {
        // Each email's labels are one Change, a label made for it included.
        await keys.under(`label:${e.messageId}`, labelWhy(e), async () => {
          const add = await Promise.all(e.add.map((n) => idOf(n)));
          const remove = e.remove.map((n) => ids.get(n)!);
          await gmail.modifyLabels(e.messageId, { add: add.filter((id): id is string => id !== null), remove });
        });
        log(`${e.messageId}: ${[e.add.length > 0 ? `added ${e.add.join(", ")}` : "", e.remove.length > 0 ? `removed ${e.remove.join(", ")}` : ""].filter(Boolean).join(" and ")} (${counts(e)})`);
      } catch (err) {
        if (err instanceof AuthError) throw err;
        problems.push(`${e.messageId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  return { dryRun: opts.dryRun, emails, created, problems };
}

/** The log's Why for an email's label change. */
function labelWhy(e: LabelPlan): string {
  if (e.state === "set-aside") return "An unreadable document: set aside";
  if (e.state === "open") return "Still open, and no document is unreadable now";
  return `All its documents are decided: ${e.target ?? ""}`;
}

/** The log's closing note: the unreadable or open documents, the documents behind the decision, or that the email was labelled before and is not in the manifest. */
function counts(e: LabelPlan): string {
  if (e.state === "set-aside") return `unreadable: ${e.unreadable.join(", ")}`;
  if (e.state === "open") return `still open: ${e.open.join(", ")}`;
  return e.filed + e.discarded > 0 ? `${e.filed} filed, ${e.discarded} discarded` : `labelled ${e.target} before, not in the manifest`;
}
