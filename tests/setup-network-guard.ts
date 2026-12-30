// The test network guard: vitest loads it first in every worker of both projects (vitest.config.ts), so it refuses a
// test's TCP connection to anything but loopback. A connection to any host but 127.0.0.0/8 (or its ::ffff: mapped
// form), ::1 or localhost is destroyed before it connects, with an error naming the host, and the test that made it
// fails. A Unix socket goes through.
//
// When it loads it also clears the proxy variables (HTTPS_PROXY, HTTP_PROXY, ALL_PROXY, upper and lower case): a client
// that honours one, as gaxios does, would connect to a proxy on loopback, which the guard lets through, and the proxy
// would carry the request on. With Node's own environment proxy on (NODE_USE_ENV_PROXY, or --use-env-proxy), which
// reads them at start-up before this file can clear them, it refuses to load, so every test fails naming the switch.
//
// It covers TCP connections made in the test's own worker, and nothing else: not UDP (node:dgram), not a direct DNS
// query (node:dns), not a child process or a worker thread a test starts, which don't load it, and not a proxy
// variable a test sets itself after it has loaded (gaxios reads them at each request).
//
// It sits on net.Socket.prototype.connect, under every client: Node's http and https, its fetch (undici) and gaxios'
// node-fetch, which googleapis sends through on Node. A guard on globalThis.fetch sees none of googleapis'
// requests. With it, a call that would reach Google, such as a media upload given no rootUrl of its own,
// becomes a red test naming www.googleapis.com rather than a request to Google.
//
// Weakening it is a one-way door (door 12), beside the sandbox's two guards.

import net from "node:net";

/**
 * Why the guard won't load, or null. Node's own environment proxy (NODE_USE_ENV_PROXY, set to anything, or the
 * --use-env-proxy flag, given or in NODE_OPTIONS) reads the proxy variables at start-up, before this file can clear
 * them, and its http and fetch then send through a proxy on loopback, which the guard lets pass.
 */
export function envProxyProblem(env: Record<string, string | undefined>, execArgv: readonly string[]): string | null {
  const flag =
    execArgv.includes("--use-env-proxy") || (env.NODE_OPTIONS ?? "").split(/\s+/).includes("--use-env-proxy");
  if (env.NODE_USE_ENV_PROXY === undefined && !flag) return null;
  return (
    "The test network guard won't run with Node's environment proxy on (NODE_USE_ENV_PROXY or --use-env-proxy): Node " +
    "reads the proxy variables at start-up, before the guard can clear them, so a test's request could leave through " +
    "a proxy. Unset it and run the tests again."
  );
}

const envProxy = envProxyProblem(process.env, process.execArgv);
if (envProxy !== null) throw new Error(envProxy);

/** The proxy variables a client may send through, cleared when the guard loads. */
const PROXY_VARIABLES = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];
for (const name of PROXY_VARIABLES) delete process.env[name];

/**
 * Whether a test may connect to host: loopback only, so all of 127.0.0.0/8 (as a dotted IPv4 address, or mapped as
 * ::ffff:127.x.y.z), ::1 and localhost. Any other form, a name or an address, is refused.
 */
function isLoopback(host: string): boolean {
  if (host === "localhost" || host === "::1") return true;
  const v4 = host.toLowerCase().startsWith("::ffff:") ? host.slice("::ffff:".length) : host;
  return net.isIPv4(v4) && v4.startsWith("127.");
}

/** What the guard's error says: tests and later tickets match on its start and the host it names. */
export const refusalText = (host: string): string =>
  `The test network guard refused a connection to ${host}: tests may connect only to loopback.`;

/**
 * The host a connect call is for, or null for a Unix socket. Node calls connect with options, with a port and an
 * optional host, with a path, or with its own normalised array whose first item is the options. As Node does (net's
 * isPipeName), text is a path only when it doesn't read as a port: "9" is port 9, not a socket named 9.
 */
function hostOf(args: readonly unknown[]): string | null {
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  if (typeof first === "string" && !(Number(first) >= 0)) return null; // a path: a Unix socket
  if (typeof first === "number" || typeof first === "string") {
    return typeof args[1] === "string" ? args[1] : "localhost";
  }
  if (typeof first === "object" && first !== null) {
    const opts = first as { host?: unknown; path?: unknown };
    if (typeof opts.path === "string" && opts.path !== "") return null;
    return typeof opts.host === "string" && opts.host !== "" ? opts.host : "localhost";
  }
  return "localhost";
}

const realConnect = net.Socket.prototype.connect;

net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]): net.Socket {
  const host = hostOf(args);
  if (host !== null && !isLoopback(host)) {
    // Destroyed before it connects: the caller sees the error as the socket's, as it would a refused connection.
    process.nextTick(() => this.destroy(new Error(refusalText(host))));
    return this;
  }
  return (realConnect as (...a: unknown[]) => net.Socket).apply(this, args);
} as typeof net.Socket.prototype.connect;
