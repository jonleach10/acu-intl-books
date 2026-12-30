// The sharing check only reads sharing (#72, plan 72 §4.6). Sharing stays the admin's job, in Drive: no code under
// src/ changes a permission or a shared drive's settings, and the one permission method on the Drive port is the
// list, a read on the write path. Reads source; runs nothing.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DRIVE_METHODS } from "../src/shared/write-path/drive";
import { REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const SOURCES = sourceFiles("src").map((file) => ({ file, text: readFileSync(join(REPO_ROOT, file), "utf8") }));

/** Each source file that matches, with the matching text. */
function offenders(pattern: RegExp): string[] {
  return SOURCES.flatMap(({ file, text }) => [...text.matchAll(pattern)].map((m) => `${file}: ${m[0]}`));
}

describe("sharing is read, never changed", () => {
  it("reads the source", () => {
    expect(SOURCES.length).toBeGreaterThan(100);
    expect(offenders(/\bpermissions\s*\.\s*list\b/g)).toEqual(["src/shared/google/drive.ts: permissions.list"]);
  });

  it("calls no Drive method that gives, changes or removes a permission", () => {
    expect(offenders(/\bpermissions\s*\.\s*(create|update|delete|patch)\b/g)).toEqual([]);
  });

  it("changes no shared drive and no file's sharing settings", () => {
    expect(offenders(/\bdrives\s*\.\s*(create|update|delete|hide|unhide)\b/g)).toEqual([]);
    expect(offenders(/\b(writersCanShare|copyRequiresWriterPermission|viewersCanCopyContent)\b/g)).toEqual([]);
  });

  it("puts listPermissions on the write path as a read, and no other permission method", () => {
    expect(DRIVE_METHODS.listPermissions).toBe("read");
    expect(Object.keys(DRIVE_METHODS).filter((name) => /permission/i.test(name))).toEqual(["listPermissions"]);
  });
});
