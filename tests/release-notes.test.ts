// "What was fixed" (#78, Q5 (a)): CHANGES.md holds every release's notes, newest first. A release refuses a version
// with no entry, and the app shows the notes since the version it updated from.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { entryFor, notesSince, parseChanges, releaseJson } from "../scripts/release/notes";

const CHANGES = `# What was fixed

Each release's notes, newest first.

## 0.4.0

- The months screen shows a month with no rows.
- Quit asks before it stops a run.

## 0.3.0

- Receipts from email are filed by date.

## 0.2.0

- A faster start.
`;

describe("parseChanges", () => {
  it("reads each release's notes, newest first", () => {
    expect(parseChanges(CHANGES)).toEqual([
      {
        version: "0.4.0",
        notes: ["The months screen shows a month with no rows.", "Quit asks before it stops a run."],
      },
      { version: "0.3.0", notes: ["Receipts from email are filed by date."] },
      { version: "0.2.0", notes: ["A faster start."] },
    ]);
  });

  it("refuses a heading that isn't a version", () => {
    expect(() => parseChanges("## Next\n\n- Something.\n")).toThrow(/Next/);
  });

  it("refuses a version with no notes", () => {
    expect(() => parseChanges("## 0.2.0\n\n## 0.1.0\n\n- First.\n")).toThrow(/0\.2\.0/);
  });

  it("refuses versions out of order, or the same version twice", () => {
    expect(() => parseChanges("## 0.2.0\n\n- A.\n\n## 0.3.0\n\n- B.\n")).toThrow(/newest first/);
    expect(() => parseChanges("## 0.2.0\n\n- A.\n\n## 0.2.0\n\n- B.\n")).toThrow(/newest first/);
  });

  it("compares versions as numbers, not text", () => {
    expect(parseChanges("## 0.10.0\n\n- A.\n\n## 0.9.0\n\n- B.\n").map((e) => e.version)).toEqual(["0.10.0", "0.9.0"]);
  });
});

describe("entryFor", () => {
  it("gives the version's entry", () => {
    expect(entryFor(parseChanges(CHANGES), "0.3.0")).toEqual({
      version: "0.3.0",
      notes: ["Receipts from email are filed by date."],
    });
  });

  it("refuses a version with no entry: every release says what was fixed", () => {
    expect(() => entryFor(parseChanges(CHANGES), "0.5.0")).toThrow(/CHANGES\.md has no entry for 0\.5\.0/);
  });
});

describe("notesSince", () => {
  it("gives every entry after the version it updated from, up to the one it updated to, newest first", () => {
    expect(notesSince(parseChanges(CHANGES), "0.2.0", "0.4.0").map((e) => e.version)).toEqual(["0.4.0", "0.3.0"]);
  });

  it("gives nothing when the update went back to an older release", () => {
    expect(notesSince(parseChanges(CHANGES), "0.4.0", "0.3.0")).toEqual([]);
  });
});

describe("releaseJson", () => {
  it("writes one key per line, so install.sh can read the version and the checksum with sed", () => {
    const text = releaseJson({ version: "0.4.0", node: "26.12.1", notes: ["A fix."], sha256: "ab".repeat(32) });

    expect(JSON.parse(text)).toEqual({
      v: 1,
      version: "0.4.0",
      node: "26.12.1",
      notes: ["A fix."],
      sha256: "ab".repeat(32),
    });
    expect(text).toMatch(/^ {2}"version": "0\.4\.0",$/m);
    expect(text).toMatch(/^ {2}"sha256": "[0-9a-f]{64}"$/m);
  });

  it("leaves the checksum out of the copy inside the archive", () => {
    expect(JSON.parse(releaseJson({ version: "0.4.0", node: "26.12.1", notes: [] }))).not.toHaveProperty("sha256");
  });
});

describe("the repo's own CHANGES.md", () => {
  it("parses, and has an entry for package.json's version", () => {
    const root = resolve(import.meta.dirname, "..");
    const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { version: string };
    const entries = parseChanges(readFileSync(resolve(root, "CHANGES.md"), "utf8"));

    expect(entryFor(entries, pkg.version).notes.length).toBeGreaterThan(0);
  });
});
