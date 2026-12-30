// Gmail v1's REST face over FakeGmail, for user `me`: labels.list and labels.create, messages.list, messages.get
// (minimal and full), messages.modify and attachments.get. The searches it answers are the app's three: a label alone,
// a label with in:inbox, a label with is:unread. Any other search, a free-text one too (the frozen CLI's --query), gets
// a 400 naming it. Synthetic data only.

import type { FakeGmail } from "../../src/sandbox/fakes/gmail";
import { type Answer, type Call, GoogleError, jsonBody, notFound, onlyParams, page, Unsupported } from "./http";

/** Gmail's system labels the fake models: the Inbox and unread. */
const SYSTEM_LABELS = ["INBOX", "UNREAD"];

/** The searches inside a label the stand-in answers, as label-email.ts sends them. */
const LABEL_SEARCHES = new Set(["in:inbox", "is:unread"]);

const BASE = "/gmail/v1/users/me";

/** Answers a Gmail call, or null when the path isn't Gmail's. */
export function gmailCall(gmail: FakeGmail, call: Call, pageLimit: number): Promise<Answer> | null {
  if (!call.path.startsWith(`${BASE}/`)) return null;
  const rest = call.path.slice(BASE.length);
  const { method } = call;
  if (rest === "/labels" && method === "GET") return labelsList(gmail, call);
  if (rest === "/labels" && method === "POST") return labelsCreate(gmail, call);
  if (rest === "/messages" && method === "GET") return messagesList(gmail, call, pageLimit);
  let m: RegExpExecArray | null;
  if ((m = /^\/messages\/([^/]+)$/.exec(rest)) && method === "GET") return messagesGet(gmail, call, m[1]!);
  if ((m = /^\/messages\/([^/]+)\/modify$/.exec(rest)) && method === "POST") return modify(gmail, call, m[1]!);
  if ((m = /^\/messages\/([^/]+)\/attachments\/([^/]+)$/.exec(rest)) && method === "GET")
    return attachment(gmail, call, m[1]!, m[2]!);
  return null;
}

async function labelsList(gmail: FakeGmail, call: Call): Promise<Answer> {
  onlyParams(call, []);
  const system = SYSTEM_LABELS.map((id) => ({ id, name: id, type: "system" }));
  const user = [...gmail.labels.keys()].map((name) => ({ id: `label:${name}`, name, type: "user" }));
  return { json: { labels: [...system, ...user] } };
}

async function labelsCreate(gmail: FakeGmail, call: Call): Promise<Answer> {
  onlyParams(call, []);
  const body = jsonBody<{ name?: string; labelListVisibility?: string; messageListVisibility?: string }>(call);
  if (!body.name) throw new GoogleError(400, "Invalid label name");
  if (gmail.labels.has(body.name) || SYSTEM_LABELS.includes(body.name.toUpperCase())) {
    throw new GoogleError(409, "Label name exists or conflicts");
  }
  const id = await gmail.ensureLabel(body.name);
  return {
    json: {
      id,
      name: body.name,
      type: "user",
      ...(body.labelListVisibility ? { labelListVisibility: body.labelListVisibility } : {}),
      ...(body.messageListVisibility ? { messageListVisibility: body.messageListVisibility } : {}),
    },
  };
}

async function messagesList(gmail: FakeGmail, call: Call, pageLimit: number): Promise<Answer> {
  onlyParams(call, ["labelIds", "q", "maxResults", "pageToken"]);
  const labelIds = call.params.getAll("labelIds");
  const q = call.params.get("q") ?? undefined;
  if (labelIds.length === 0) throw new Unsupported(`the Gmail search "${q ?? ""}" with no label`);
  if (labelIds.length > 1) throw new Unsupported(`a Gmail search in more than one label`);
  if (q !== undefined && !LABEL_SEARCHES.has(q)) throw new Unsupported(`the Gmail search "${q}"`);
  const labelId = labelIds[0]!;
  if (!gmail.labels.has(labelId.replace(/^label:/, ""))) throw new GoogleError(400, `Invalid label: ${labelId}`);
  const ids = await gmail.listMessageIds({ labelId, ...(q === undefined ? {} : { query: q }) });
  const { items, nextPageToken } = page(ids, call, { sizeParam: "maxResults", defaultSize: 100, limit: pageLimit });
  return {
    json: {
      ...(items.length === 0 ? {} : { messages: items.map((id) => ({ id, threadId: id })) }),
      ...(nextPageToken ? { nextPageToken } : {}),
      resultSizeEstimate: items.length,
    },
  };
}

async function messagesGet(gmail: FakeGmail, call: Call, id: string): Promise<Answer> {
  onlyParams(call, ["format"]);
  if (!gmail.messages.has(id)) throw notFound("Requested entity was not found.");
  const format = call.params.get("format") ?? "full";
  const labelIds = await gmail.getLabelIds(id);
  if (format === "minimal") return { json: { id, threadId: id, labelIds } };
  if (format === "full") return { json: { id, threadId: id, labelIds, payload: await gmail.getMessage(id) } };
  throw new Unsupported(`messages.get with format ${format}`);
}

async function modify(gmail: FakeGmail, call: Call, id: string): Promise<Answer> {
  onlyParams(call, []);
  if (!gmail.messages.has(id)) throw notFound("Requested entity was not found.");
  const body = jsonBody<{ addLabelIds?: string[]; removeLabelIds?: string[] }>(call);
  try {
    await gmail.modifyLabels(id, { add: body.addLabelIds ?? [], remove: body.removeLabelIds ?? [] });
  } catch (err) {
    throw new GoogleError(400, err instanceof Error ? err.message : String(err));
  }
  return { json: { id, threadId: id, labelIds: await gmail.getLabelIds(id) } };
}

async function attachment(gmail: FakeGmail, call: Call, messageId: string, attachmentId: string): Promise<Answer> {
  onlyParams(call, []);
  const held = gmail.messages.get(messageId)?.attachments[attachmentId];
  if (held === undefined) throw notFound("Requested entity was not found.");
  const bytes = await gmail.getAttachment(messageId, attachmentId);
  return { json: { attachmentId, size: bytes.length, data: bytes.toString("base64url") } };
}
