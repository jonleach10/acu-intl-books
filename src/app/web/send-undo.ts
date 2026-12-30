// Sends the undo of a save: a look, or the confirm. What the answer means is click-undo.ts's.

import { type SavedThing, type UndoAnswer, undoneAs, type UndoSend, undoUnanswered } from "./click-undo";
import { postJson, refusal } from "./http";

export async function sendUndo(send: UndoSend, of: SavedThing): Promise<UndoAnswer> {
  const { path, body } = send;
  try {
    const res = body === null ? await fetch(path) : await postJson(path, body);
    return undoneAs(res.status, (res.ok ? await res.json() : await refusal(res)) as Parameters<typeof undoneAs>[1]);
  } catch {
    return undoUnanswered(send, of);
  }
}
