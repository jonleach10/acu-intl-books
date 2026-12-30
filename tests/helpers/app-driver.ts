// Drives a started app over its loopback address, as its own page does: from the launch link it prints, a run or its
// preview by name, to the run's done event.

import type { RunKind } from "../../src/app/api";

/** The launch link the app prints once it listens: its port and this launch's token. Null when the text has none. */
export function launchLink(stdout: string): { port: number; token: string } | null {
  const m = /^http:\/\/127\.0\.0\.1:(\d+)\/\?token=([A-Za-z0-9_-]+)\s*$/m.exec(stdout);
  return m === null ? null : { port: Number(m[1]), token: m[2]! };
}

export interface RunEnd {
  outcome: string;
  counts: Record<string, number>;
}

/** Starts a run, or its preview, and reads its events to the end. Throws when the done event is of the other kind. */
export function appDriver({ port, token }: { port: number; token: string }) {
  const origin = `http://127.0.0.1:${port}`;
  const headers = { cookie: `books-token=${token}`, origin };
  return {
    async run(kind: RunKind, mode: "preview" | "live"): Promise<RunEnd> {
      const started = await fetch(`${origin}/api/runs`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(mode === "preview" ? { kind, preview: true } : { kind }),
      });
      if (started.status !== 202) throw new Error(`POST /api/runs answered ${started.status}.`);
      const { runId } = (await started.json()) as { runId: string };
      const events = await fetch(`${origin}/api/runs/${runId}/events`, { headers });
      if (events.status !== 200) throw new Error(`The run's events answered ${events.status}.`);
      const done = (await events.text())
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice("data: ".length)) as { type: string; preview?: true } & RunEnd)
        .find((event) => event.type === "done");
      if (done === undefined) throw new Error("The run's events ended with no done event.");
      if ((done.preview === true) !== (mode === "preview")) throw new Error(`The done event isn't a ${mode} run's.`);
      return { outcome: done.outcome, counts: done.counts };
    },
  };
}
