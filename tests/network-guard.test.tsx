// The test network guard (tests/setup-network-guard.ts) in the dom project, where the screens' tests run in jsdom: a
// connection to anything but loopback is refused before it connects, naming the host, and a loopback listener still
// answers. Its twin, network-guard.test.ts, checks the same in the node project.

import { describe, expect, it } from "vitest";
import { guardChecks, LOOPBACK_HOSTS, NOT_LOOPBACK_HOSTS } from "./network-guard-checks";

describe("the test network guard, in the dom project", () => {
  it("refuses a request to 192.0.2.1, naming the host", async () => {
    await expect(guardChecks.requestTo("http://192.0.2.1/")).rejects.toThrow(
      "The test network guard refused a connection to 192.0.2.1",
    );
  });

  it("lets a loopback listener answer", async () => {
    await expect(guardChecks.loopbackAnswers()).resolves.toEqual(["127.0.0.1 ok", "localhost ok"]);
  });

  // Node takes text that reads as a number as a port, not a Unix socket's path.
  it('refuses a port given as text ("9"), naming the host', async () => {
    for (const error of await guardChecks.textPortErrors("192.0.2.1")) {
      expect(error).toContain("The test network guard refused a connection to 192.0.2.1");
    }
  });

  it.each(LOOPBACK_HOSTS)("lets a connection to %s through: it is loopback", async (host) => {
    await expect(guardChecks.guardRefuses(host)).resolves.toBe(false);
  });

  it.each(NOT_LOOPBACK_HOSTS)("refuses a connection to %s: it isn't loopback", async (host) => {
    await expect(guardChecks.guardRefuses(host)).resolves.toBe(true);
  });

  // A proxy on loopback would pass the guard and carry the request on, so the guard clears them when it loads.
  it("has cleared every proxy variable before a test runs", () => {
    expect(guardChecks.proxyVariablesSet()).toEqual([]);
  });
});
