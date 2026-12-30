// A picture on this Mac: how large it is, and the picture as a JPEG that a page can show. picture-program.ts has the real
// port, over macOS's own sips. Types only, so the sandbox and the tests can fake it.

export interface PictureSize {
  /** In pixels, as they lie in the file: a photo taken sideways may have the two the other way round. */
  width: number;
  height: number;
}

export interface PicturePort {
  /** Null when the picture can't be opened. */
  size(picture: Uint8Array): Promise<PictureSize | null>;
  /**
   * The picture as a JPEG with a long side of at most `longSide` pixels, and never larger than it was; null when that
   * can't be made. A photo taken sideways keeps the tag that says so, and a browser shows it upright by that.
   */
  jpeg(picture: Uint8Array, longSide: number): Promise<Uint8Array | null>;
}
