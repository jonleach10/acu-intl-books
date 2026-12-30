/** One to three places in a line of the server's log, as a pattern's source: files of the app's own code, each with its line. */
export const PLACES = String.raw` at src/[\w/.-]+\.ts:\d+(, src/[\w/.-]+\.ts:\d+){0,2}`;

/** A whole line of the server's log that ends with an error's class and its places. `start` is a pattern's source. */
export const logLine = (start: string): RegExp => new RegExp(`^${start}${PLACES}$`);
