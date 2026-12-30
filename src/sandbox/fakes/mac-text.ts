// In-memory fake of macOS's text reader: it answers what a test or the sandbox says, and starts nothing.

import type { MacPagePort, MacTextPort, MacTextResult } from "../../shared/reading/mac-text";

export class FakeMacText implements MacTextPort, MacPagePort {
  /** Every path it was asked to read, in order. */
  readonly asked: string[] = [];
  /** Every page it was asked to draw, in order, as "<path>#<page>". */
  readonly drawn: string[] = [];

  /** `answers` by path. A file it wasn't told about has no text. `pictures` as `drawn` names them. */
  constructor(
    private readonly answers: Readonly<Record<string, MacTextResult>> = {},
    private readonly pictures: Readonly<Record<string, Uint8Array>> = {},
  ) {}

  async read(path: string): Promise<MacTextResult> {
    this.asked.push(path);
    return this.answers[path] ?? { ok: false, why: "no-text" };
  }

  async draw(path: string, page: number): Promise<Uint8Array | null> {
    this.drawn.push(`${path}#${page}`);
    return this.pictures[`${path}#${page}`] ?? null;
  }
}
