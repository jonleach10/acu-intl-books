// The test network guard (tests/setup-network-guard.ts) in the node project: a connection to anything but loopback is
// refused before it connects, naming the host, and a loopback listener still answers. Its twin,
// network-guard.test.tsx, checks the same in the dom project. 192.0.2.1 is TEST-NET-1: never routed, so even a guard
// that failed open would reach nothing.

import { describe, expect, it } from "vitest";
import { guardChecks, LOOPBACK_HOSTS, NOT_LOOPBACK_HOSTS } from "./network-guard-checks";
import { envProxyProblem } from "./setup-network-guard";
describe("the test network guard, in the node project", () => {
  it("refuses a request to 192.0.2.1, naming the host", async () => {
    await expect(guardChecks.requestTo("http://192.0.2.1/")).rejects.toThrow(
      "The test network guard refused a connection to 192.0.2.1",
    );
  });

  // A .invalid name never resolves, so without the guard this fails on the lookup, and with it before any lookup.
  it("refuses fetch to a named host the same way, before any lookup", async () => {
    await expect(guardChecks.fetchCause("https://stand-in.invalid/drive/v3/about")).resolves.toContain(
      "refused a connection to stand-in.invalid",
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

// Node's own environment proxy (NODE_USE_ENV_PROXY, or --use-env-proxy) reads the proxy variables at start-up, before
// the guard can clear them, and sends through a proxy on loopback that the guard lets pass. So the
// guard refuses to load with it on: every test fails, naming the switch.
describe("the test network guard with Node's environment proxy on", () => {
  it("refuses to load when NODE_USE_ENV_PROXY is set, to any value", () => {
    expect(envProxyProblem({ NODE_USE_ENV_PROXY: "1" }, [])).toContain("NODE_USE_ENV_PROXY");
    expect(envProxyProblem({ NODE_USE_ENV_PROXY: "0" }, [])).toContain("NODE_USE_ENV_PROXY");
  });

  it("refuses to load when --use-env-proxy is a flag or in NODE_OPTIONS", () => {
    expect(envProxyProblem({}, ["--use-env-proxy"])).toContain("--use-env-proxy");
    expect(envProxyProblem({ NODE_OPTIONS: "--max-old-space-size=4096 --use-env-proxy" }, [])).toContain(
      "--use-env-proxy",
    );
  });

  it("loads with neither", () => {
    expect(envProxyProblem({ NODE_OPTIONS: "--max-old-space-size=4096" }, ["--conditions=node"])).toBeNull();
  });
});
