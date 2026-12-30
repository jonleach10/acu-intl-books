// The Node a release pins (#78, Q6 (a)): an exact version in release/node-version, whose major is the one CI tests
// (.nvmrc), so the admin's Mac runs the Node the tests ran on.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");

describe("release/node-version", () => {
  it("is an exact version whose major is .nvmrc's", () => {
    const pin = readFileSync(resolve(ROOT, "release/node-version"), "utf8").trim();
    const nvmrc = readFileSync(resolve(ROOT, ".nvmrc"), "utf8").trim();

    expect(pin).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pin.split(".")[0]).toBe(nvmrc);
  });
});
