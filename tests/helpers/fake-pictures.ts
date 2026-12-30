// A picture port for tests, in place of the Mac's sips. A picture here is text: its size, then what it shows. Anything
// else can't be opened.

import type { PicturePort, PictureSize } from "../../src/shared/reading/picture";

export const madeUpPicture = (width: number, height: number, shows: string): string => `${width}x${height} ${shows}`;

const MADE_UP = /^(\d+)x(\d+) ([^]*)$/;
const textOf = (picture: Uint8Array): string => Buffer.from(picture).toString("utf8");

/** What a made-up picture shows. */
export const shownOn = (picture: Uint8Array): string => MADE_UP.exec(textOf(picture))![3]!;

export class FakePictures implements PicturePort {
  /** The size of each JPEG it made, in order. */
  made: PictureSize[] = [];
  /** Pictures it can measure and then can't turn into a JPEG, by what they show. */
  broken = new Set<string>();

  async size(picture: Uint8Array): Promise<PictureSize | null> {
    const m = MADE_UP.exec(textOf(picture));
    return m === null ? null : { width: Number(m[1]), height: Number(m[2]) };
  }

  async jpeg(picture: Uint8Array, longSide: number): Promise<Uint8Array | null> {
    const size = await this.size(picture);
    if (size === null || this.broken.has(shownOn(picture))) return null;
    const by = Math.min(1, longSide / Math.max(size.width, size.height));
    const made = { width: Math.round(size.width * by), height: Math.round(size.height * by) };
    this.made.push(made);
    return Buffer.from(madeUpPicture(made.width, made.height, shownOn(picture)));
  }
}
