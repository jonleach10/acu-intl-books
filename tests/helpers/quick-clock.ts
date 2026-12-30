// The real clock with short pauses, for tests of the app's real start. A run that takes the run lock waits two seconds
// before it reads its claim back, and the app builds its own ports, so a test can't hand it the fake clock. Here a pause
// still goes through Node's timer, a hundredth as long, and `waits` holds the length each caller asked for.
//
//   vi.mock("../src/shared/clock", async (importOriginal) =>
//     (await import("./helpers/quick-clock")).withQuickClock(await importOriginal()),
//   );

type ClockModule = typeof import("../../src/shared/clock");

/** Each pause asked for, in milliseconds, in order. */
export const waits: number[] = [];

export const withQuickClock = (real: ClockModule): ClockModule => ({
  ...real,
  realClock: {
    ...real.realClock,
    wait: (ms) => {
      waits.push(ms);
      return real.realClock.wait(ms / 100);
    },
  },
});
