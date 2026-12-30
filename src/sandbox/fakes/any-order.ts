// Drive gives a file's properties as a map, and its keys come in another order from one request to the next. The fake Drive
// does so too, so that nothing that goes by the order passes a test. The same calls give the same orders, so a run can be
// repeated.

import { createHash } from "node:crypto";

/** One for each fake Drive. */
export class AnyOrder {
  private asked = 0;
  private readonly last = new Map<string, string>();

  /** The same map with its keys in some order. Three keys or more never come twice running in one order for one `of`. */
  give<T>(of: string, map: Readonly<Record<string, T>>): Record<string, T> {
    const by = String(this.asked++);
    const rank = (key: string): string => createHash("md5").update(`${by} ${key}`).digest("hex");
    const keys = Object.keys(map).sort((a, b) => (rank(a) < rank(b) ? -1 : 1));
    if (keys.length > 2 && keys.join() === this.last.get(of)) keys.push(keys.shift()!);
    this.last.set(of, keys.join());
    return Object.fromEntries(keys.map((key) => [key, map[key]!]));
  }
}
