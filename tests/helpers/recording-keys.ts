// A ChangeKeys port that records what a run function tells the log (#52b §2.6), so a tool's test can check its
// keys and Whys without the log. `events` is shared, so a fake's own writes can be pushed between `under` and `end`
// to show the write happened inside its key's body.

import type { ChangeKeys } from "../../src/shared/write-path/changes";

export function recordingKeys(events: string[] = []): { events: string[]; keys: ChangeKeys } {
  return {
    events,
    keys: {
      assign: (key, why, what) =>
        void events.push(
          `assign ${key} "${why}" cells ${(what.cells ?? []).map((c) => `${c.tab}:${c.row}`).join(",")} files ${(what.files ?? []).join(",")}`,
        ),
      under: async (key, why, body) => {
        events.push(`under ${key} "${why}"`);
        try {
          return await body(() => `change of ${key}`);
        } finally {
          events.push(`end ${key}`);
        }
      },
    },
  };
}
