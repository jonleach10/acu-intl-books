// A Drive file's bytes in memory, both ways: what an upload sends, and a read that stops at a size limit. The Drive
// wrapper and the fake Drive share these rules. Pure: it loads neither googleapis nor node:fs, so the sandbox's fakes
// can use it.

/** What an upload sends: a local file, or bytes that never touch this Mac's disk. One of the two. */
export type UploadSource =
  { localPath: string; bytes?: undefined } | { /** Sent exactly as given. */ bytes: Uint8Array; localPath?: undefined };

/** Throws unless an upload names exactly one source; the types say so too. The write path asks before it logs. */
export function checkUploadSource(opts: { localPath?: string | undefined; bytes?: Uint8Array | undefined }): void {
  if ((opts.localPath === undefined) === (opts.bytes === undefined))
    throw new Error("An upload takes a local path or bytes, and only one of them");
}

/**
 * A file is larger than the read's caller allows. The message names the file by its ID only, since a bank export's name
 * can hold an account number, and leaves out the limit, which the bank identifier scrub could blank as a long number.
 */
export class FileTooLargeError extends Error {
  constructor(
    readonly fileId: string,
    readonly maxBytes: number,
  ) {
    super(`The file ${fileId} is larger than this read allows`);
  }
}

/** Throws unless a read's limit is one: no comparison with NaN is ever true, so it would let any file through. */
export function checkByteLimit(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
    throw new Error("The size limit of a read is a whole number of bytes");
}

/**
 * A stream's bytes, up to the limit. It stops at the first chunk past it, which closes the stream and its connection,
 * so it takes in at most the limit and one chunk. The result is a copy that shares its memory with nothing.
 */
export async function readWithin(
  stream: AsyncIterable<Uint8Array>,
  fileId: string,
  maxBytes: number,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maxBytes) throw new FileTooLargeError(fileId, maxBytes);
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}
