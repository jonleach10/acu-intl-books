// Counts what the app would ask Google, on the fakes: each request by name, and how many had to follow one another. Every
// call of a port's method is one request on the real ports, whatever the fake calls inside itself, and opening the Drive
// is one too (it looks the shared drive up by name); opening a spreadsheet is none.

import type { FakePorts } from "../../src/sandbox/fakes/ports";
import { DRIVE_METHODS } from "../../src/shared/write-path/drive";
import { SHEETS_METHODS } from "../../src/shared/write-path/run";

export interface Requests {
  /** Each request in the order it was sent, such as `tool readCells Settings`. */
  names: string[];
  /** The most requests of which each was sent only once the one before was answered. */
  inARow: () => number;
}

/** Watches every request from now on. `named` gives each spreadsheet's name by its ID. */
export function countRequests(fakes: FakePorts, named: Readonly<Record<string, string>>): Requests {
  const names: string[] = [];
  let rounds = 0;
  let round: Promise<void> | null = null;
  // Everything sent before any answer comes is one round. All else the app does between two requests are microtasks, and
  // they are done before the next setImmediate.
  const send = <T>(name: string, ask: () => Promise<T>): Promise<T> => {
    names.push(name);
    if (round === null) {
      rounds++;
      round = new Promise((answered) =>
        setImmediate(() => {
          round = null;
          answered();
        }),
      );
    }
    return round.then(ask);
  };
  const watched = <P extends object>(name: string, port: P, methods: object): P =>
    new Proxy(port, {
      get(own, key) {
        const value: unknown = Reflect.get(own, key, own);
        if (typeof value !== "function") return value;
        // On the fake itself, so what it calls inside itself isn't counted.
        const call = (...args: unknown[]) => (value as (...a: unknown[]) => Promise<unknown>).apply(own, args);
        if (typeof key !== "string" || !Object.hasOwn(methods, key)) return call;
        return (...args: unknown[]) =>
          send([name, key, ...(typeof args[0] === "string" ? [args[0]] : [])].join(" "), () => call(...args));
      },
    });

  const { openSheets, openDrive, whoAmI } = fakes;
  fakes.openSheets = async (target) => watched(named[target.id] ?? target.id, await openSheets(target), SHEETS_METHODS);
  fakes.openDrive = () => send("drive open", async () => watched("drive", await openDrive(), DRIVE_METHODS));
  fakes.whoAmI = () => send("whoAmI", whoAmI);
  return { names, inARow: () => rounds };
}
