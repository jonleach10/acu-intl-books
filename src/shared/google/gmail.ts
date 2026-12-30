// Gmail for the signed-in account: labels, message ids, full messages and attachments. The only writes
// are creating a label and adding or removing labels on a message (removing INBOX moves it out of the
// Inbox, as Gmail's "Move to" does; removing UNREAD marks it read): nothing is deleted or sent. A token from before Gmail was added, or a project without the Gmail API, fails with an AuthError
// that says what to do.

import type { gmail_v1 } from "googleapis/build/src/apis/gmail/v1";
import type { OAuth2Client } from "google-auth-library";
import type { GmailPart } from "../gmail-part";
import { AuthError } from "./auth";
import { googleClients, type GoogleTarget } from "./clients";
import { DOWNLOAD_MS } from "./time-limits";

export class Gmail {
  private readonly api: gmail_v1.Gmail;

  /** `target` is a test's stand-in (clients.ts). */
  constructor(auth: OAuth2Client, target?: GoogleTarget) {
    this.api = googleClients(auth, target).gmail;
  }

  async labelId(name: string): Promise<string | null> {
    const res = await call(() => this.api.users.labels.list({ userId: "me" }));
    return res.data.labels?.find((l) => l.name === name)?.id ?? null;
  }

  /** The label's id; creates the label when it does not exist (a nested name like "Processed/Filed" works as it is). */
  async ensureLabel(name: string): Promise<string> {
    const existing = await this.labelId(name);
    if (existing) return existing;
    const res = await call(() => this.api.users.labels.create({ userId: "me", requestBody: { name, labelListVisibility: "labelShow", messageListVisibility: "show" } }));
    if (!res.data.id) throw new Error(`Gmail created the label "${name}" without an id`);
    return res.data.id;
  }

  /** Adds and removes labels (by id) on one message. Nothing else about the message changes. */
  async modifyLabels(messageId: string, change: { add: string[]; remove: string[] }): Promise<void> {
    await call(() => this.api.users.messages.modify({ userId: "me", id: messageId, requestBody: { addLabelIds: change.add, removeLabelIds: change.remove } }));
  }

  async listMessageIds(opts: { labelId?: string; query?: string }): Promise<string[]> {
    const ids: string[] = [];
    let pageToken: string | undefined;
    do {
      const res = await call(() =>
        this.api.users.messages.list({ userId: "me", ...(opts.labelId ? { labelIds: [opts.labelId] } : {}), ...(opts.query ? { q: opts.query } : {}), maxResults: 100, pageToken }),
      );
      ids.push(...(res.data.messages ?? []).flatMap((m) => (m.id ? [m.id] : [])));
      pageToken = res.data.nextPageToken ?? undefined;
    } while (pageToken);
    return ids;
  }

  /** The message's label ids ("INBOX" while it is in the Inbox), without its content. */
  async getLabelIds(id: string): Promise<string[]> {
    const res = await call(() => this.api.users.messages.get({ userId: "me", id, format: "minimal" }));
    return res.data.labelIds ?? [];
  }

  async getMessage(id: string): Promise<GmailPart> {
    const res = await call(() => this.api.users.messages.get({ userId: "me", id, format: "full" }));
    return res.data.payload ?? {};
  }

  /** One that isn't there within the limit fails, however slow Gmail is. */
  async getAttachment(messageId: string, attachmentId: string, limitMs = DOWNLOAD_MS): Promise<Buffer> {
    const res = await call(() =>
      this.api.users.messages.attachments.get({ userId: "me", messageId, id: attachmentId }, { signal: AbortSignal.timeout(limitMs) }),
    );
    return Buffer.from(res.data.data ?? "", "base64url");
  }
}

const RETRIES = 5;

/** One API call: waits and retries on Gmail's per-minute quota (2, 4, 8, 16, 32 s), and names the fix for a sign-in problem. */
async function call<T>(fn: () => Promise<T>, attempt = 0): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/Quota exceeded|rateLimitExceeded|userRateLimitExceeded|Too Many Requests/i.test(message) && attempt < RETRIES) {
      await new Promise((resolve) => setTimeout(resolve, 2000 * 2 ** attempt));
      return call(fn, attempt + 1);
    }
    if (/insufficient authentication scopes|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(message)) {
      throw new AuthError("The Google token has no Gmail access yet. Run `npm run auth` again to add Gmail (read and label changes).");
    }
    if (/Gmail API has not been used|SERVICE_DISABLED|accessNotConfigured/i.test(message)) {
      const link = /https:\/\/console\.developers\.google\.com\/apis\/api\/gmail\.googleapis\.com\/overview\?project=\d+/.exec(message)?.[0];
      throw new AuthError(
        `The Gmail API is off in the Cloud project the sign-in uses${link ? `: enable it at ${link}` : " (docs/google-setup.md, step 3)"}. If you just enabled it, wait a few minutes and retry.`,
      );
    }
    throw err;
  }
}
