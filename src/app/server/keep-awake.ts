// Keeps this Mac from falling asleep by itself while a run goes. macOS has a command for it: with `-i` an idle Mac stays
// awake, and with `-w` the command ends when this process does, so neither Quit nor a crash leaves it behind. The display
// may go dark, and closing the lid still puts the Mac to sleep. No setting of the Mac is changed.

import { type ChildProcess, spawn } from "node:child_process";

/** Keeps the Mac awake until what it gives is called. That may be called twice. */
export type KeepAwake = () => () => void;

/** The Mac sleeps when it would: for tests, and wherever nothing real is started. */
export const mayFallAsleep: KeepAwake = () => () => {};

type Start = (command: string, args: readonly string[]) => Pick<ChildProcess, "on" | "kill" | "unref">;

const real: Start = (command, args) => spawn(command, args, { stdio: "ignore" });

/** `log` hears when the command can't be started, or ends too soon: the run goes on all the same. It never throws. */
export function keepAwake(log: (line: string) => void, pid = process.pid, start: Start = real): KeepAwake {
  const tell = (why: string): void => log(`The Mac may fall asleep during this run: ${why}`);
  const nameOf = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? "it couldn't be kept awake";
  return () => {
    try {
      const child = start("/usr/bin/caffeinate", ["-i", "-w", String(pid)]);
      let isOver = false;
      child.on("error", (err) => tell(nameOf(err)));
      child.on("exit", (code) => {
        if (!isOver) tell(`caffeinate ended by itself, ${code ?? "stopped by a signal"}`);
      });
      // It never holds this process open.
      child.unref();
      return () => {
        isOver = true;
        child.kill();
      };
    } catch (err) {
      // Some failures are thrown at once, and don't come as an event.
      tell(nameOf(err));
      return mayFallAsleep();
    }
  };
}
