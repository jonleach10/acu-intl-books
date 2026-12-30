// A Drive file's bytes in memory, both ways: `upload` from bytes and `readBytes` up to a limit, on the real wrapper
// against the Google stand-in (both modes), on the fake Drive and through the write path. Where the stand-in is too
// well behaved (a connection cut half-way, a file that never ends), a bare loopback server stands in for Drive.
// A bank export will go this way, so its bytes may reach no disk, log row or error. Synthetic data only.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { inspect } from "node:util";
import { gzipSync } from "node:zlib";
import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDisk } from "../src/sandbox/fakes/disk";
import { FAKE_UPLOADED_AT, FakeDrive, FakeInboxDrive } from "../src/sandbox/fakes/drive";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { FileTooLargeError } from "../src/shared/drive-bytes";
import { SharedDrive, type DriveFile, type UploadOptions } from "../src/shared/google/drive";
import { realPorts } from "../src/shared/real-ports";
import { DRIVE_METHODS } from "../src/shared/write-path/drive";
import { withLog } from "../src/shared/write-path/run";
import { startGoogleStandIn, type GoogleStandIn } from "./google-stand-in";
import { multipartParts } from "./google-stand-in/http";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";
import { REPO_ROOT } from "./helpers/source-imports";

// The real node:fs, with the calls that open or write a file watched.
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof fs>();
  return {
    ...real,
    createReadStream: vi.fn(real.createReadStream),
    createWriteStream: vi.fn(real.createWriteStream),
    writeFileSync: vi.fn(real.writeFileSync),
  };
});

const CSV = "text/csv";
const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const md5 = (bytes: Uint8Array): string => createHash("md5").update(bytes).digest("hex");
/** What an export looks like: German letters and a made-up IBAN. */
const EXPORT_TEXT =
  "Buchungstag;Empfänger;IBAN;Betrag\n02.01.2026;Muster & Söhne Großhandel;DE00 1234 5678 9012 3456 78;-12,50\n";

/** The bodies that go wrong when bytes are taken for text, or for a file that must hold something. */
const BODIES: [string, Uint8Array][] = [
  ["an empty file", new Uint8Array(0)],
  ["German letters in UTF-8", text(EXPORT_TEXT)],
  ["German letters in Latin-1, which isn't valid UTF-8", Uint8Array.from(Buffer.from(EXPORT_TEXT, "latin1"))],
  ["every byte value, with line ends at the end", Uint8Array.from([...Array(256).keys(), 13, 10, 13, 10])],
  ["a part of a larger buffer", text(`before${EXPORT_TEXT}after`).subarray(6, 60)],
  ["more than one chunk", new Uint8Array(300_000).map((_, i) => i % 251)],
];

const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });

/** The same bytes, compared at once: `toEqual` goes through 300,000 of them one by one, for seconds on a busy Mac. */
function expectBytes(got: Uint8Array | undefined, wanted: Uint8Array): void {
  expect(got?.length).toBe(wanted.length);
  expect(Buffer.from(got!).equals(wanted), "the same bytes").toBe(true);
}

/** What a call threw; a call that didn't throw fails the test. */
async function thrownBy(call: Promise<unknown>): Promise<Error & { status?: number; code?: unknown }> {
  try {
    await call;
  } catch (err) {
    return err as Error;
  }
  throw new Error("The call didn't fail");
}

function localFile(bytes: Uint8Array): string {
  const path = join(fs.mkdtempSync(join(tmpdir(), "drive-bytes-")), "export.csv");
  fs.writeFileSync(path, bytes);
  return path;
}

describe.each(["shared-drive", "my-drive"] as const)("the Drive wrapper on the stand-in, %s", (space) => {
  let standIn: GoogleStandIn;
  let drive: SharedDrive;
  let folder: string;
  beforeEach(async () => {
    standIn = await startGoogleStandIn({ driveName: "Demo finances", space });
    folder = standIn.drive.addPath(["Demo finances", "Bank statements"]);
    const open = space === "my-drive" ? SharedDrive.openMyDriveFolder : SharedDrive.open;
    drive = await open(auth, "Demo finances", standIn.target);
    vi.clearAllMocks();
  });
  afterEach(async () => {
    expect(standIn.refused, "the stand-in refused a call").toEqual([]);
    await standIn.stop();
  });

  it.each(BODIES)("uploads exactly the bytes given and reads them back: %s", async (_, bytes) => {
    const file = await drive.upload({ id: "gen-1", folderId: folder, name: "export.csv", bytes, mimeType: CSV });

    expect(file).toMatchObject({ id: "gen-1", name: "export.csv", parents: [folder], mimeType: CSV });
    expect(file.md5Checksum).toBe(md5(bytes));
    expectBytes(standIn.drive.bytes.get("gen-1"), bytes);

    const read = await drive.readBytes("gen-1", bytes.length);
    expectBytes(read, bytes);
    expect(read.buffer.byteLength, "no other data shares the result's memory").toBe(bytes.length);
  });

  it("asks Drive when a file was made and last changed, which for a new one is the same moment", async () => {
    await drive.upload({ id: "gen-1", folderId: folder, name: "export.csv", bytes: text(EXPORT_TEXT), mimeType: CSV });

    const { createdTime, modifiedTime } = await drive.getFile("gen-1");

    expect([createdTime, modifiedTime]).toEqual([FAKE_UPLOADED_AT, FAKE_UPLOADED_AT]);
    // The stand-in answers every field, asked for or not; Google only what is asked for.
    expect(standIn.requests.at(-1)!.query).toMatch(/createdTime.+modifiedTime/);
  });

  it("puts nothing on the disk, either way", async () => {
    await drive.upload({ id: "gen-1", folderId: folder, name: "a.csv", bytes: text(EXPORT_TEXT), mimeType: CSV });
    await drive.readBytes("gen-1", 1000);

    expect(fs.createWriteStream).not.toHaveBeenCalled();
    expect(fs.writeFileSync).not.toHaveBeenCalled();
    expect(fs.createReadStream).not.toHaveBeenCalled();
  });

  it.each(BODIES)("gives the same Drive file from a local path as from bytes: %s", async (_, bytes) => {
    const to = { folderId: folder, name: "a.csv", mimeType: CSV, appProperties: { a: "1" }, properties: { b: "2" } };
    const fromPath = await drive.upload({ ...to, id: "gen-path", localPath: localFile(bytes) });
    const fromBytes = await drive.upload({ ...to, id: "gen-bytes", bytes });

    const asPath = (f: DriveFile) => JSON.parse(JSON.stringify(f).replaceAll("gen-bytes", "gen-path")) as DriveFile;
    expect(asPath(fromBytes)).toEqual(fromPath);
    expectBytes(standIn.drive.bytes.get("gen-bytes"), standIn.drive.bytes.get("gen-path")!);
  });

  it("refuses a file larger than the limit before asking for its bytes", async () => {
    const id = standIn.drive.putFile(folder, "a.csv", text("123456"), CSV).id;
    const err = await thrownBy(drive.readBytes(id, 5));

    expect(err).toBeInstanceOf(FileTooLargeError);
    expect(err).toMatchObject({ fileId: id, maxBytes: 5 });
    expect(standIn.requests.filter((r) => r.query.includes("alt=media"))).toEqual([]);
    expect(await drive.readBytes(id, 6)).toEqual(text("123456"));
  });

  it.each([
    ["no size", null],
    ["a size that is too small", "1"],
    ["a size that isn't a number", "unknown"],
  ])("holds the limit while the bytes come in when Drive gives %s", async (_, said) => {
    const id = standIn.drive.putFile(folder, "a.csv", text("123456"), CSV).id;
    standIn.sizes.set(id, said);

    expect(await thrownBy(drive.readBytes(id, 5))).toBeInstanceOf(FileTooLargeError);
    expect(await drive.readBytes(id, 6)).toEqual(text("123456"));
  });

  it.each([NaN, Infinity, -1, 1.5, undefined as unknown as number])(
    "refuses %s as a limit, sending nothing",
    async (limit) => {
      const id = standIn.drive.putFile(folder, "a.csv", text("1"), CSV).id;
      const before = standIn.requests.length;
      await expect(drive.readBytes(id, limit)).rejects.toThrow("The size limit of a read is a whole number of bytes");
      expect(standIn.requests).toHaveLength(before);
    },
  );

  it("passes on Drive's 404 for a file it can't see", async () => {
    expect(await thrownBy(drive.readBytes("missing", 10))).toMatchObject({ status: 404 });
  });

  it("a retry under the same ID after an upload that did land gets a 409, and Drive holds the file once", async () => {
    const upload = standIn.drive.upload.bind(standIn.drive);
    standIn.drive.upload = async (opts) => {
      await upload(opts);
      standIn.drive.upload = upload;
      throw new Error("Internal error");
    };
    const opts = { id: "gen-1", folderId: folder, name: "a.csv", bytes: text(EXPORT_TEXT), mimeType: CSV };

    expect(await thrownBy(drive.upload(opts))).toMatchObject({ status: 500 });
    expect(await thrownBy(drive.upload(opts))).toMatchObject({ status: 409 });
    expect(standIn.drive.files.map((f) => f.id)).toEqual(["gen-1"]);
    expect(await drive.readBytes("gen-1", 1000)).toEqual(text(EXPORT_TEXT));
  });
});

/** A loopback server in Drive's place, which `answer` runs. It answers the search for the shared drive itself. */
async function bareDrive(answer: (req: IncomingMessage, res: ServerResponse, url: URL) => void) {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://bare");
    if (url.pathname === "/drive/v3/drives") json(res, 200, { drives: [{ id: "drive", name: "Demo finances" }] });
    else answer(req, res, url);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const rootUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  stops.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return (client = auth) => SharedDrive.open(client, "Demo finances", { rootUrl });
}
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

/** A Drive that gives no size, and whose media answer is `media`. */
const mediaDrive = async (media: (req: IncomingMessage, res: ServerResponse) => void) =>
  (
    await bareDrive((req, res, url) => (url.searchParams.get("alt") === "media" ? media(req, res) : json(res, 200, {})))
  )();

describe("reading a file whose bytes don't come as promised", () => {
  it("stops a file that never ends, and closes the connection", async () => {
    let sent = 0;
    let closed: () => void;
    const hungUp = new Promise<void>((resolve) => (closed = resolve));
    const drive = await mediaDrive((_, res) => {
      res.writeHead(200, { "content-type": CSV });
      const more = (): void => {
        while (!res.destroyed && res.write(Buffer.alloc(16_384, "x"))) sent += 16_384;
      };
      res.on("drain", more).on("close", () => closed());
      more();
    });

    expect(await thrownBy(drive.readBytes("endless", 100_000))).toBeInstanceOf(FileTooLargeError);
    await hungUp;
    expect(sent).toBeGreaterThan(0);
  });

  it.each([
    ["its length given", { "content-length": "1000" }],
    ["no length given", {}],
  ])("fails, rather than giving half a file, when the connection is cut with %s", async (_, headers) => {
    const drive = await mediaDrive((_req, res) => {
      res.writeHead(200, { "content-type": CSV, ...headers });
      res.write(EXPORT_TEXT, () => setTimeout(() => res.destroy(), 20));
    });
    const err = await thrownBy(drive.readBytes("cut", 1000));
    expect(err).not.toBeInstanceOf(FileTooLargeError);
    expect(inspect(err, { depth: 12 })).not.toContain("Söhne");
  });

  it("fails when an answer ends early and looks whole, by Drive's own checksum", async () => {
    const whole = text(EXPORT_TEXT);
    let sent = whole.subarray(0, 40);
    const drive = await (
      await bareDrive((_req, res, url) => {
        if (url.searchParams.get("alt") === "media") res.writeHead(200, { "content-type": CSV }).end(sent);
        else json(res, 200, { md5Checksum: md5(whole) });
      })
    )();
    const err = await thrownBy(drive.readBytes("cut", 1000));
    expect(err.message).toBe("The file cut didn't arrive whole");
    expect(inspect(err, { depth: 12 })).not.toContain("Buchungstag");
    sent = whole;
    expectBytes(await drive.readBytes("cut", 1000), whole);
  });

  it.each([
    ["before its answer", false],
    ["half-way", true],
  ])("gives up a file that stalls %s, and closes the connection", async (_, isBegun) => {
    let closed = 0;
    const drive = await mediaDrive((_req, res) => {
      res.on("close", () => closed++);
      if (!isBegun) return;
      res.writeHead(200, { "content-type": CSV });
      res.write(EXPORT_TEXT);
    });
    const folder = fs.mkdtempSync(join(tmpdir(), "drive-bytes-"));
    try {
      const failed = [
        await thrownBy(drive.readBytes("stalled", 1000, 300)),
        await thrownBy(drive.download("stalled", join(folder, "stalled.pdf"), 300)),
      ];
      expect(inspect(failed, { depth: 12 })).not.toContain("Söhne");
      await expect.poll(() => closed).toBe(2);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it("counts a compressed answer by its real size", async () => {
    const bytes = new Uint8Array(1_000_000);
    const drive = await mediaDrive((_, res) => {
      res.writeHead(200, { "content-type": CSV, "content-encoding": "gzip" }).end(gzipSync(bytes));
    });
    expect(await thrownBy(drive.readBytes("packed", 999_999))).toBeInstanceOf(FileTooLargeError);
    expect((await drive.readBytes("packed", 1_000_000)).length).toBe(1_000_000);
  });
});

describe("a failed upload from bytes behaves as one from a file", () => {
  const BIG = Uint8Array.from(Buffer.from(EXPORT_TEXT.repeat(30_000))); // about 3 MB: more than the sockets buffer
  const whole = async (req: IncomingMessage): Promise<Buffer> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  };
  const FAILURES: [string, (req: IncomingMessage, res: ServerResponse) => Promise<void>, object][] = [
    [
      "Drive answers 503",
      async (req, res) => {
        await whole(req);
        json(res, 503, { error: { code: 503, message: "Backend error" } });
      },
      { status: 503 },
    ],
    [
      "Drive refuses the sign-in",
      async (req, res) => {
        await whole(req);
        json(res, 401, { error: { code: 401, message: "Invalid credentials" } });
      },
      { status: 401 },
    ],
    [
      "Drive answers before it has taken the body",
      async (_, res) => json(res, 429, { error: { code: 429, message: "Quota exceeded" } }),
      {},
    ],
    [
      "the connection is lost waiting for the answer",
      async (req) => {
        await whole(req);
        req.socket.destroy();
      },
      { code: "ECONNRESET" },
    ],
    [
      "the connection is lost half-way through the body",
      async (req) => void req.once("data", () => req.socket.destroy()),
      {},
    ],
  ];

  describe.each(FAILURES)("%s", (_, fail, shows) => {
    it.each(["localPath", "bytes"] as const)(
      "from %s: sent once, fails, and a retry sends every byte again",
      async (from) => {
        const got: { meta: unknown; bytes: Buffer }[] = [];
        let calls = 0;
        // Signed in as the tools are, with a refresh token the client could use to send a call again.
        const client = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
        client.setCredentials({ access_token: "stand-in-token", refresh_token: "stand-in-refresh" });
        const open = await bareDrive((req, res, url) => {
          expect(url.pathname).toBe("/upload/drive/v3/files");
          if (++calls === 1) return void fail(req, res);
          void whole(req).then((body) => {
            const call = { method: "POST", path: url.pathname, params: url.searchParams, headers: req.headers, body };
            const [meta, media] = multipartParts(call);
            got.push({ meta: JSON.parse(meta!.bytes.toString("utf8")), bytes: media!.bytes });
            json(res, 200, { id: "gen-1", name: "a.csv" });
          });
        });
        const drive = await open(client);
        const to = { id: "gen-1", folderId: "folder", name: "a.csv", mimeType: CSV };
        const opts: UploadOptions = from === "bytes" ? { ...to, bytes: BIG } : { ...to, localPath: localFile(BIG) };

        const err = await thrownBy(drive.upload(opts));
        expect(err).toMatchObject(shows);
        expect(calls, "the client never sends an upload again by itself").toBe(1);

        await drive.upload(opts);
        expect(calls).toBe(2);
        expect(got[0]!.meta).toEqual({ id: "gen-1", name: "a.csv", parents: ["folder"] });
        expect(got[0]!.bytes.equals(BIG)).toBe(true);
      },
    );

    it("the error holds none of the bytes", async () => {
      const open = await bareDrive((req, res) => void fail(req, res));
      const drive = await open();
      const err = await thrownBy(
        drive.upload({ id: "gen-1", folderId: "folder", name: "a.csv", mimeType: CSV, bytes: BIG }),
      );
      expect(buffersIn(err).filter((b) => b.includes("Söhne"))).toEqual([]);
      expect(inspect(err, { depth: 12, maxStringLength: null })).not.toContain("Söhne");
    });
  });

  it("the search for bytes in an error does find those a stream still holds", () => {
    const body = new PassThrough();
    body.write(Buffer.from(EXPORT_TEXT));
    const err = Object.assign(new Error("lost"), { config: { data: body } });
    expect(buffersIn(err).filter((b) => b.includes("Söhne"))).not.toEqual([]);
  });

  it("offline, where the client never took the body, the error holds none of the bytes either", async () => {
    const standIn = await startGoogleStandIn({ driveName: "Demo finances" });
    const drive = await SharedDrive.open(auth, "Demo finances", standIn.target);
    await standIn.stop();
    const err = await thrownBy(
      drive.upload({ id: "gen-1", folderId: "folder", name: "a.csv", mimeType: CSV, bytes: BIG }),
    );
    expect(err).toMatchObject({ code: "ECONNREFUSED" });
    expect(buffersIn(err).filter((b) => b.includes("Söhne"))).toEqual([]);
  });

  /** Every byte array an error leads to, however deep. */
  function buffersIn(root: unknown): Buffer[] {
    const seen = new Set<unknown>();
    const found: Buffer[] = [];
    const queue: unknown[] = [root];
    while (queue.length > 0) {
      const at = queue.pop();
      if ((typeof at !== "object" && typeof at !== "function") || at === null || seen.has(at)) continue;
      seen.add(at);
      if (ArrayBuffer.isView(at)) {
        found.push(Buffer.from(at.buffer as ArrayBuffer, at.byteOffset, at.byteLength));
        continue;
      }
      if (at instanceof Map || at instanceof Set) queue.push(...at.values());
      for (const key of Reflect.ownKeys(at)) {
        const held = Reflect.getOwnPropertyDescriptor(at, key);
        if (held && "value" in held) queue.push(held.value);
      }
    }
    return found;
  }
});

describe("the fake Drive", () => {
  const folderIn = (drive: FakeInboxDrive) => drive.addPath(["2026 Demo Finances", "Bank statements"]);

  it.each(BODIES)("holds the same file from a path as from bytes, and reads it back: %s", async (_, bytes) => {
    const disk = new MemoryDisk();
    disk.writeFileSync("/demo/export.csv", bytes);
    const drive = new FakeInboxDrive(disk);
    const to = { folderId: folderIn(drive), name: "a.csv", mimeType: CSV };
    const fromPath = await drive.upload({ ...to, localPath: "/demo/export.csv" });
    const fromBytes = await drive.upload({ ...to, bytes });

    expect(fromBytes.md5Checksum).toBe(md5(bytes));
    expect({ ...fromBytes, id: "" }).toEqual({ ...fromPath, id: "" });
    expectBytes(await drive.readBytes(fromBytes.id, bytes.length), bytes);
    expectBytes(await drive.readBytes(fromPath.id, bytes.length), bytes);
    expect([...disk.files.keys()]).toEqual(["/demo/export.csv"]);
  });

  it("needs no disk for bytes, and its copy is its own", async () => {
    const drive = new FakeInboxDrive();
    const bytes = text("123");
    const { id } = await drive.upload({ folderId: folderIn(drive), name: "a.csv", mimeType: CSV, bytes });
    bytes[0] = 0;
    (await drive.readBytes(id, 3))[1] = 0;
    expect(await drive.readBytes(id, 3)).toEqual(text("123"));
  });

  it("holds the limit as the wrapper does, and fails for a file it doesn't hold", async () => {
    const drive = new FakeInboxDrive();
    const { id } = drive.putFile(folderIn(drive), "a.csv", text("123456"), CSV);
    expect(await thrownBy(drive.readBytes(id, 5))).toBeInstanceOf(FileTooLargeError);
    await expect(drive.readBytes(id, NaN)).rejects.toThrow("The size limit of a read is a whole number of bytes");
    await expect(drive.readBytes("missing", 5)).rejects.toThrow("missing");
  });

  it("refuses a path and bytes together, the plain one too", async () => {
    const both = { name: "a.csv", mimeType: CSV, localPath: "/demo/a.csv", bytes: text("1") };
    for (const drive of [new FakeDrive(), new FakeInboxDrive()])
      await expect(
        drive.upload({ ...both, folderId: drive.addPath(["A"]) } as unknown as UploadOptions),
      ).rejects.toThrow("only one of them");
  });

  it("refuses an upload under an ID it already holds, as Drive's 409 does", async () => {
    const drive = new FakeInboxDrive();
    const opts = { id: "gen-1", folderId: folderIn(drive), name: "a.csv", mimeType: CSV, bytes: text("1") };
    await drive.upload(opts);
    expect(await thrownBy(drive.upload(opts))).toMatchObject({ status: 409 });
    expect(drive.files).toHaveLength(1);
  });
});

describe("the logged Drive", () => {
  const LOCAL = "/demo/export.csv";
  async function setUp() {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    const folder = fakes.drive.addPath(["2026 Demo Finances", "Bank statements"]);
    fakes.disk.writeFileSync(LOCAL, text(EXPORT_TEXT));
    const drive = await withLog(fakes, demoContext(tool)).openDrive();
    const to = { folderId: folder, name: "a.csv", mimeType: CSV, properties: { "export.v": "1" } };
    return { fakes, toolFolder, drive, to, rows: () => logRows(fakes, toolFolder) };
  }

  it("logs an upload from bytes first, under its generated ID, with the rows a file's has", async () => {
    const a = await setUp();
    const b = await setUp();
    const atUpload: string[][] = [];
    const upload = b.fakes.drive.upload.bind(b.fakes.drive);
    b.fakes.drive.upload = async (opts) => {
      atUpload.push((await b.rows()).map((r) => r.Kind ?? ""));
      return upload(opts);
    };

    await a.drive.upload({ ...a.to, localPath: LOCAL });
    const file = await b.drive.upload({ ...b.to, bytes: text(EXPORT_TEXT) });

    expect(file).toMatchObject({ id: "gen1", md5Checksum: md5(text(EXPORT_TEXT)) });
    expect(atUpload).toEqual([["log made", "file uploaded", "file properties"]]);
    expect(await b.rows()).toEqual(await a.rows());
    expect(JSON.stringify(await b.rows())).not.toMatch(/Söhne|DE00|Buchungstag/);
  });

  it("sends the bytes as they were given, though the caller changes its own while the row is logged", async () => {
    const { drive, to } = await setUp();
    const bytes = text(EXPORT_TEXT);
    const going = drive.upload({ ...to, id: "gen-1", bytes });
    bytes.fill(0);
    await going;
    expectBytes(await drive.readBytes("gen-1", 1000), text(EXPORT_TEXT));
  });

  it.each(["localPath", "bytes"] as const)(
    "a failed upload from %s leaves its row, and a retry works",
    async (from) => {
      const { fakes, drive, to, rows } = await setUp();
      const opts: UploadOptions = {
        ...to,
        id: "gen-kept",
        ...(from === "bytes" ? { bytes: text(EXPORT_TEXT) } : { localPath: LOCAL }),
      };
      fakes.drive.failFolder = "Bank statements";
      await expect(drive.upload(opts)).rejects.toThrow("Drive is down");
      const uploaded = async () => (await rows()).filter((r) => r.Kind === "file uploaded").map((r) => r.What);
      expect(await uploaded()).toEqual(["a.csv (gen-kept)"]);
      expect(fakes.drive.bytes.size).toBe(0);

      fakes.drive.failFolder = null;
      await drive.upload(opts);
      expect(await uploaded()).toEqual(["a.csv (gen-kept)", "a.csv (gen-kept)"]);
      expect(await drive.readBytes("gen-kept", 1000)).toEqual(text(EXPORT_TEXT));
    },
  );

  it("uploads nothing when the log can't be appended to", async () => {
    const { fakes, toolFolder, drive, to } = await setUp();
    await drive.upload({ ...to, bytes: text("first") });
    fakes.sheet((await fakes.drive.findSpreadsheet(toolFolder, "Log 2026"))!).throwOnBatch = new Error(
      "Sheets is down",
    );

    await expect(drive.upload({ ...to, bytes: text("second") })).rejects.toThrow("Sheets is down");
    expect(fakes.drive.uploads).toHaveLength(1);
  });

  it.each([
    ["both", { localPath: LOCAL, bytes: text("1") }],
    ["neither", {}],
  ])("refuses an upload with %s a path and bytes before it is logged", async (_, source) => {
    const { fakes, drive, to, rows } = await setUp();
    await expect(drive.upload({ ...to, ...source } as unknown as UploadOptions)).rejects.toThrow(
      "An upload takes a local path or bytes, and only one of them",
    );
    expect(await rows()).toEqual([]);
    expect(fakes.drive.uploads).toEqual([]);
  });

  it("reads bytes straight through, within the limit, and logs nothing", async () => {
    const { fakes, drive, to, rows } = await setUp();
    const { id } = fakes.drive.putFile(to.folderId, "a.csv", text(EXPORT_TEXT), CSV);
    expect(DRIVE_METHODS.readBytes).toBe("read");
    expect(await drive.readBytes(id, 1000)).toEqual(text(EXPORT_TEXT));
    expect(await thrownBy(drive.readBytes(id, 5))).toBeInstanceOf(FileTooLargeError);
    expect(await rows()).toEqual([]);
  });

  it("does both on the real ports, as the app and the tools open them", async () => {
    const standIn = await startGoogleStandIn({ driveName: DEMO_PROGRAM.sharedDriveName });
    stops.push(() => standIn.stop());
    const { tool } = await toolSpreadsheetIn({ drive: standIn.drive } as unknown as FakePorts);
    const folderId = standIn.drive.addPath(["2026 Demo Finances", "Bank statements"]);
    const ports = realPorts(DEMO_PROGRAM, async () => auth, { google: standIn.target });
    const drive = await withLog(ports, demoContext(tool)).openDrive();
    const year = await drive.findFolder(drive.driveId, "2026 Demo Finances");
    await drive.findFolder(year!, "Bank statements");

    const file = await drive.upload({ folderId, name: "a.csv", mimeType: CSV, bytes: text(EXPORT_TEXT) });
    expect(await drive.readBytes(file.id, 1000)).toEqual(text(EXPORT_TEXT));

    const paths = standIn.requests.map((r) => r.path);
    const logged = paths.findLastIndex((p) => p.endsWith(":batchUpdate"));
    expect(logged).toBeGreaterThan(paths.indexOf("/drive/v3/files/generateIds"));
    expect(paths.indexOf("/upload/drive/v3/files")).toBeGreaterThan(logged);
    expect(standIn.refused).toEqual([]);
  });
});

describe("the errors", () => {
  it("name a file by its ID, and give no long number for the scrub to blank", () => {
    const err = new FileTooLargeError("file-1", 50_000_000);
    expect(err.message).toBe("The file file-1 is larger than this read allows");
    expect(err.maxBytes).toBe(50_000_000);
  });
});

describe("who calls it", () => {
  const sources = ["src", "scripts"].flatMap((top) =>
    (fs.readdirSync(join(REPO_ROOT, top), { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => ({ path: `${top}/${f}`, source: fs.readFileSync(join(REPO_ROOT, top, f), "utf8") })),
  );

  it("only what reads the bank's kept exports, and what fills in the blank form, reads a Drive file into memory", () => {
    const named = sources.filter(({ source }) => /\breadBytes\b/.test(source)).map(({ path }) => path);
    expect(named.sort()).toEqual([
      "src/app/server/finish-import-run.ts",
      "src/sandbox/fakes/drive.ts",
      "src/shared/google/drive.ts",
      "src/shared/ports.ts",
      "src/shared/write-path/drive.ts",
      "src/tools/import-bank-statement/kept-exports.ts",
      // It hands the reader of the kept exports its Drive.
      "src/tools/receipts-inbox/form-bookings.ts",
      "src/tools/receipts-inbox/records.ts",
    ]);
  });

  /**
   * The six that upload from bytes, each with its reason: a problem report is text the app made, a demo scene plants
   * made-up text in the fake Drive, the bank's file is kept as the admin gave it, the app keeps no copy of an
   * email's document, a record of a cash payment is made in memory, and a form it makes is signed, so no copy stays on
   * this Mac. Drive gets each byte for byte.
   */
  const FROM_BYTES = [
    "src/app/server/report-drive.ts",
    "src/sandbox/shots/plant-late-move.ts",
    "src/tools/import-bank-statement/keep-export.ts",
    "src/tools/receipts-inbox/cash.ts",
    "src/tools/receipts-inbox/pull-email.ts",
    "src/tools/receipts-inbox/records.ts",
  ];

  it("every other upload outside the Drive's own modules names a local path, and none names bytes", () => {
    const calls = sources.flatMap(({ path, source }) =>
      [...source.matchAll(/\.upload\(/g)].map((m) => ({ path, args: argumentsAt(source, m.index + m[0].length) })),
    );
    const callers = calls.filter(({ path }) => !/^src\/(shared\/write-path|sandbox\/fakes)\/drive\.ts$/.test(path));
    expect(callers.length).toBeGreaterThanOrEqual(8);
    const fromBytes = callers.filter(({ args }) => !/\blocalPath\b/.test(args) || /\bbytes\b/.test(args));
    // The admin's own filing only hands on what `runFile` uploads, which names a local path.
    const byHand = { path: "src/tools/receipts-inbox/by-hand.ts", args: "opts" };
    expect(fromBytes).toContainEqual(byHand);
    const others = fromBytes.filter(({ path, args }) => path !== byHand.path || args !== byHand.args);
    // Each once: a second upload from bytes in one of them needs a look too.
    expect(others.map(({ path }) => path).sort()).toEqual(FROM_BYTES);
  });

  /** A call's arguments, from just inside its bracket to the one that closes it. */
  function argumentsAt(source: string, start: number): string {
    let end = start;
    for (let depth = 1; depth > 0 && end < source.length; end++) {
      if (source[end] === "(") depth++;
      if (source[end] === ")") depth--;
    }
    return source.slice(start, end - 1);
  }
});
