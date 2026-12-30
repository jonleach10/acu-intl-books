// What went wrong, as a problem code (#77, plan 77 §4.1): classifyError reads an error's class, HTTP status and
// Node code, never its message, so two errors of one kind with different messages give the same code.
// Synthetic values only.

import { constants } from "node:os";
import { describe, expect, it } from "vitest";
import { AuthError } from "../src/shared/google-errors";
import { PlainError } from "../src/shared/plain-error";
import { classifyError } from "../src/shared/problem-report/classify";
import { PROBLEM_CODES, PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { findHeader, HeaderNotFoundError } from "../src/shared/sheet-cells";

/** An error shaped as googleapis throws one: a status and a numeric code beside the message. */
function apiError(status: number, message = "Request failed"): Error {
  return Object.assign(new Error(message), { status, code: status });
}

/** An error shaped as Node throws one for the network: a string code beside the message. */
function netError(code: string): Error {
  return Object.assign(new Error(`getaddrinfo ${code} sheets.example.org`), { code });
}

/** A changed sheet layout, as HeaderNotFoundError is: recognised by its name alone. */
function headerNotFound(message: string): Error {
  const err = new Error(message);
  err.name = "HeaderNotFoundError";
  return err;
}

describe("classifyError", () => {
  it.each([
    ["google-signed-out", new AuthError("Sign in again: npm run auth")],
    ["google-no-access", apiError(403)],
    ["google-no-access", apiError(404)],
    ["google-busy", apiError(429)],
    ["google-busy", Object.assign(new Error("Quota exceeded for quota metric"), { code: 403 })],
    ["google-unreachable", apiError(500)],
    ["google-unreachable", apiError(503)],
    ["google-unreachable", netError("ENOTFOUND")],
    ["google-unreachable", netError("ECONNRESET")],
    ["google-unreachable", netError("ETIMEDOUT")],
    ["google-unreachable", netError("EAI_AGAIN")],
    ["sheet-layout", headerNotFound("No header row with Date, Vendor in October 2026")],
    ["step-failed", new Error("Something else")],
    ["step-failed", new TypeError("x is not a function")],
    ["step-failed", "a thrown string"],
    ["step-failed", null],
    ["step-failed", apiError(400)],
  ] as const)("gives %s", (code, err) => {
    expect(classifyError(err, "failed")).toBe(code);
  });

  it("gives sheet-layout for findHeader's own error (Q10 (a))", () => {
    let thrown: unknown;
    try {
      findHeader([["Date", "Vendor"]], ["Date", "Vendor", "Receipt"]);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(HeaderNotFoundError);
    expect(classifyError(thrown, "failed")).toBe("sheet-layout");
  });

  it("reads Node's code from the error's cause, as fetch throws it", () => {
    const err = new TypeError("fetch failed", { cause: Object.assign(new Error("dns"), { code: "ENOTFOUND" }) });
    expect(classifyError(err, "failed")).toBe("google-unreachable");
  });

  /** Every code this Mac has for a network or a host that can't be reached, from Node itself. */
  const networkCodes = Object.keys(constants.errno).filter((c) =>
    /^E(NET|HOST|CONN)|^E(TIMEDOUT|ADDRNOTAVAIL)$/.test(c),
  );

  it("knows every code Node gives for a network that isn't there", () => {
    expect(networkCodes).toEqual(
      expect.arrayContaining(["ENETUNREACH", "ENETDOWN", "EHOSTUNREACH", "ECONNREFUSED", "ECONNABORTED", "ETIMEDOUT"]),
    );
    for (const code of [...networkCodes, "ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "EAI_NONAME"])
      expect([code, classifyError(netError(code), "failed")]).toEqual([code, "google-unreachable"]);
  });

  it.each([
    ["the call Node was making", { code: "EPERM", syscall: "connect" }],
    ["a DNS query's own code", { code: "ESERVFAIL", syscall: "queryA" }],
    ["node-fetch's class", { name: "FetchError", type: "system", code: "EPROTO" }],
    ["node-fetch's class, with no code", { name: "FetchError", type: "premature-close" }],
    [
      "Google's client, with a request and no response",
      { config: { url: "https://x.example" }, code: "CERT_HAS_EXPIRED" },
    ],
    ["Google's client, with no code", { config: { url: "https://x.example" }, response: undefined }],
  ])("knows a lost connection by its kind, whatever its code: %s", (_what, facts) => {
    expect(classifyError(Object.assign(new Error("x"), facts), "failed")).toBe("google-unreachable");
  });

  it.each([
    ["an answer from Google", { config: { url: "https://x.example" }, response: {}, status: 400 }],
    ["a disk that is full", { code: "ENOSPC", syscall: "write", path: "/demo" }],
    ["a file that isn't there", { code: "ENOENT", syscall: "open", path: "/demo" }],
    ["Google's client, with a response and no status", { config: { url: "https://x.example" }, response: {} }],
  ])("takes nothing else for one: %s", (_what, facts) => {
    expect(classifyError(Object.assign(new Error("x"), facts), "failed")).toBe("step-failed");
  });

  it("never blames Google for what the app says in its own words, such as a lost connection to Amazon", () => {
    const amazon = Object.assign(new PlainError("Amazon couldn't be read (ECONNREFUSED)"), { code: "ECONNREFUSED" });
    expect(classifyError(amazon, "failed")).toBe("step-failed");
  });

  it("gives lock-lost for a run that lost its lock, whatever the error", () => {
    expect(classifyError(undefined, "lost-lock")).toBe("lock-lost");
    expect(classifyError(apiError(503), "lost-lock")).toBe("lock-lost");
  });

  it("gives the same code for two errors of one class with different messages", () => {
    const a = headerNotFound("No header row in Example Vendor's tab");
    const b = headerNotFound("Column Receipt missing in DE00123456780000009876");
    expect(classifyError(a, "failed")).toBe(classifyError(b, "failed"));
    expect(classifyError(apiError(404, "File 1AbCdEfGhIjKlMnOpQrStUvWxYz0123 not found"), "failed")).toBe(
      classifyError(apiError(404, "Requested entity was not found."), "failed"),
    );
  });

  it("never takes a code from a status or Node code it doesn't know", () => {
    expect(classifyError(Object.assign(new Error("x"), { code: "ENOENT" }), "failed")).toBe("step-failed");
    expect(classifyError(Object.assign(new Error("x"), { status: "forbidden" }), "failed")).toBe("step-failed");
  });
});

describe("the problem codes' words", () => {
  it("gives every code a sentence and what still works, each a full sentence", () => {
    for (const code of PROBLEM_CODES) {
      const words = PROBLEM_WORDS[code];
      expect(words.stuck).toMatch(/^[A-Z].*\.$/);
      expect(words.works).toMatch(/^[A-Z].*\.$/);
    }
  });

  it("keeps the words plain: no em dash, no ellipsis character, no digits, no ID or link", () => {
    for (const code of PROBLEM_CODES) {
      for (const text of Object.values(PROBLEM_WORDS[code])) {
        expect(text).not.toMatch(/[—…\d]|https?:|@/);
      }
    }
  });
});
