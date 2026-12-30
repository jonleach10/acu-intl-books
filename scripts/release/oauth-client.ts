// The app's OAuth client, from the file Google Cloud gives for a Desktop client. A published release carries it, and
// nothing prints it. Pure: the caller reads the file.

import { MASK } from "../guard/shapes";

export interface AppClient {
  /** What a release's oauth-client.json holds: the client's id and secret, all the app reads (src/shared/google/auth.ts). */
  text: string;
  /** The client's id, to tell two clients apart: one client can have two secrets. */
  id: string;
  /** The text with the client's id and secret hidden, for anything that is printed. */
  hide(text: string): string;
}

const CLIENT_ID = /^([A-Za-z0-9_-]+)\.apps\.googleusercontent\.com$/;
const CLIENT_SECRET = /^[A-Za-z0-9_-]+$/;

/**
 * The client a Desktop client's file holds, or null when the file is anything else, such as a saved token or a web
 * client. The rest of the file, the Cloud project's name among it, is left behind. It never says what the file held:
 * JSON.parse quotes the text it can't read.
 */
export function appClient(file: string): AppClient | null {
  let installed: { client_id?: unknown; client_secret?: unknown } | null | undefined;
  try {
    installed = (JSON.parse(file) as { installed?: typeof installed } | null)?.installed;
  } catch {
    return null;
  }
  const { client_id: id, client_secret: secret } = installed ?? {};
  if (typeof id !== "string" || typeof secret !== "string") return null;
  const own = CLIENT_ID.exec(id)?.[1];
  if (own === undefined || !CLIENT_SECRET.test(secret)) return null;
  return {
    text: `${JSON.stringify({ installed: { client_id: id, client_secret: secret } }, null, 2)}\n`,
    id,
    hide: (text) => [secret, id, own].reduce((shown, value) => shown.replaceAll(value, MASK), text),
  };
}
