// Stands in for launcher/read-text.js where the Mac's reader isn't: tests/mac-text.test.ts runs it with node. What it
// does follows from the file's name. It notes each start beside the file, so a test can count them.

import { appendFileSync } from "node:fs";
import { basename } from "node:path";
import process from "node:process";

const given = process.argv.slice(2);
const path = given[0];
appendFileSync(`${path}.starts`, "x");

switch (basename(path)) {
  case "told.pdf": {
    const corners = [
      [0, 20],
      [90, 20],
      [0, 10],
    ];
    const text = JSON.stringify({ given, env: process.env });
    process.stdout.write(JSON.stringify({ pages: [{ width: 100, height: 100, lines: [{ text, corners }] }] }));
    break;
  }
  case "crashes.pdf":
    process.stderr.write("Canary receipt text");
    process.exit(1);
    break;
  case "too-much.pdf":
    process.stdout.write("x".repeat(40 * 1024 * 1024));
    break;
  default:
    process.stdout.write("Canary receipt text, not JSON");
}
