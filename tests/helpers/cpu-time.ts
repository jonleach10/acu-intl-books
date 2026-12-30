/**
 * How long a piece of work takes in CPU time, in milliseconds, with its result. For a test that code isn't slow: the
 * clock also counts the time a busy Mac gives to other programs, and CPU time doesn't. It counts this process's work,
 * and Vitest runs each worker in a process of its own.
 */
export function cpuTime<T>(work: () => T): { result: T; ms: number } {
  const from = process.cpuUsage();
  const result = work();
  const { user, system } = process.cpuUsage(from);
  return { result, ms: (user + system) / 1000 };
}
