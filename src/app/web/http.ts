// What the screens share about talking to the app's server.

import { APP_NAME } from "../../shared/app-name";
import type { Refused } from "../api";

/** What a screen says when the server doesn't answer at all. */
export const APP_NOT_RUNNING = `${APP_NAME} isn't running. Open it again from the Dock.`;

/** The server's message for a refused or failed request: JSON from a route, plain text from the access checks. */
export async function failure(res: Response): Promise<string> {
  return (await refusal(res)).error;
}

/** The same, with the problem the server kept, when it kept one. */
export async function refusal(res: Response): Promise<Refused> {
  if (res.headers.get("content-type")?.includes("application/json")) return (await res.json()) as Refused;
  return { error: await res.text() };
}

/** POSTs a JSON body, as every route that takes one expects it. */
export function postJson(path: string, body: unknown): Promise<Response> {
  return fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
