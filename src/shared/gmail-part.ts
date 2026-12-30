// The shape of a Gmail message as the Gmail wrapper returns it. Shared, so the wrapper doesn't
// depend on a tool; receipts-inbox/email.ts re-exports it.

/** The parts of a Gmail `users.messages.get` payload (format "full") that are read here. */
export interface GmailPart {
  mimeType?: string | null;
  filename?: string | null;
  headers?: { name?: string | null; value?: string | null }[] | null;
  body?: { data?: string | null; attachmentId?: string | null; size?: number | null } | null;
  parts?: GmailPart[] | null;
}
