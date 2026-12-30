// The checks both network guard tests run, so the node and dom projects check exactly the same things, with Node's own
// http so jsdom's window doesn't stand in for the request. The dom project type-checks with the screens' settings,
// which have no Node types (src/app/web/tsconfig.json), so this file takes Node's http as a builtin at run time, typed
// with only what it uses, rather than importing it.

interface Answer {
  statusCode?: number;
  resume(): void;
}
interface Request {
  on(event: "error", listener: (err: Error) => void): void;
  setTimeout(ms: number, listener: () => void): void;
  destroy(err: Error): void;
}
interface Listener {
  listen(port: number, host: string, ready: () => void): void;
  address(): { port: number } | string | null;
  close(): void;
}
interface Http {
  get(url: string, answered: (res: Answer) => void): Request;
  createServer(handle: (req: unknown, res: { end(body: string): void }) => void): Listener;
}

interface Socket {
  once(event: "connect", listener: () => void): void;
  once(event: "error", listener: (err: Error) => void): void;
  destroy(): void;
}
interface Net {
  // A port may be a number or text that reads as one, as Node takes it: typed `unknown` to pass the text form.
  connect(port: unknown, host: string): Socket;
  connect(options: { port: number; host: string }): Socket;
  Socket: new () => { connect(port: unknown, host: string): Socket };
}

const nodeProcess = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: string): unknown; env: Record<string, string | undefined> };
  }
).process;
const builtin = (id: string): unknown => nodeProcess.getBuiltinModule(id);
const http = builtin("node:http") as Http;
const net = builtin("node:net") as Net;

/** The proxy variables the guard clears when it loads, upper and lower case: gaxios and others send through them. */
export const PROXY_VARIABLES = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];

/** The proxy variables set in this worker: none, once the guard has loaded. */
function proxyVariablesSet(): string[] {
  return PROXY_VARIABLES.filter((name) => nodeProcess.env[name] !== undefined);
}

/** A GET that resolves with the status, or rejects with the socket's error. */
function requestTo(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.setTimeout(2000, () => req.destroy(new Error(`no answer from ${url} in 2 s`)));
  });
}

/** Node's fetch wraps the socket's error as its cause: the cause's message, or "" when the fetch answered. */
async function fetchCause(url: string): Promise<string> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) });
    return "";
  } catch (err) {
    const cause = (err as { cause?: unknown }).cause;
    return cause instanceof Error ? cause.message : String(cause ?? err);
  }
}

/** A listener on 127.0.0.1, asked once by its address and once as localhost. */
async function loopbackAnswers(): Promise<string[]> {
  const server = http.createServer((_req, res) => res.end("ok"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  try {
    const answers: string[] = [];
    for (const host of ["127.0.0.1", "localhost"]) {
      const status = await requestTo(`http://${host}:${port}/`);
      answers.push(`${host} ${status === 200 ? "ok" : status}`);
    }
    return answers;
  } finally {
    server.close();
  }
}

/**
 * A socket's first error, or "" when it connects or gives none within a second. The guard's refusal comes on the next
 * tick, so a second is plenty; a loopback address with nothing on it may never answer on a Mac.
 */
function firstError(socket: Socket): Promise<string> {
  return new Promise((resolve) => {
    const done = (message: string): void => {
      clearTimeout(timer);
      socket.destroy();
      resolve(message);
    };
    const timer = setTimeout(() => done(""), 1000);
    socket.once("connect", () => done(""));
    socket.once("error", (err) => done(err.message));
  });
}

/**
 * A connection to port 9 given as text ("9"), which Node takes as a port, not a Unix socket's path: the errors of
 * net.connect and of a new Socket's connect.
 */
function textPortErrors(host: string): Promise<string[]> {
  return Promise.all([firstError(net.connect("9", host)), firstError(new net.Socket().connect("9", host))]);
}

/** Whether the guard refuses a connection to port 9 on host: only its own refusal counts, not a refused connection. */
async function guardRefuses(host: string): Promise<boolean> {
  return (await firstError(net.connect({ port: 9, host }))).includes("The test network guard refused");
}

export const guardChecks = { requestTo, fetchCause, loopbackAnswers, textPortErrors, guardRefuses, proxyVariablesSet };

/** Loopback in every form the guard lets through: all of 127.0.0.0/8, its ::ffff: mapped form, ::1 and localhost. */
export const LOOPBACK_HOSTS = [
  "127.0.0.1",
  "127.0.0.2",
  "127.1.2.3",
  "127.255.255.254",
  "::ffff:127.0.0.1",
  "::1",
  "localhost",
];

/**
 * Hosts near loopback that the guard refuses: 192.0.2.1 is TEST-NET-1, never routed; .invalid never resolves; 0.0.0.0
 * isn't a loopback address, so it's refused too, though it would reach only this Mac.
 */
export const NOT_LOOPBACK_HOSTS = [
  "192.0.2.1",
  "::ffff:192.0.2.1",
  "0.0.0.0",
  "127.0.0.1.invalid",
  "localhost.invalid",
];
