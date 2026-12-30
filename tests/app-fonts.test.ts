// The screens' fonts ship with the app (#96, Q2): the admin's browser loads EB Garamond and Inter from the app
// itself, never from Google. Reads the screens' source files; no network, no browser.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const WEB = resolve(import.meta.dirname, "../src/app/web");

/** Every file under the screens' folder, by path relative to it. */
function webFiles(dir = WEB, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? webFiles(join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
  );
}

const read = (path: string): string => readFileSync(join(WEB, path), "utf8");
const STYLESHEETS = webFiles().filter((path) => path.endsWith(".css"));

interface FontFace {
  stylesheet: string;
  body: string;
}

const FONT_FACES: FontFace[] = STYLESHEETS.flatMap((stylesheet) =>
  [...read(stylesheet).matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => ({ stylesheet, body: m[1] ?? "" })),
);

const descriptor = (face: FontFace, name: string): string | undefined =>
  new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(face.body)?.[1]?.trim();

const urls = (css: string): string[] => [...css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)].map((m) => m[2] ?? "");

describe("the screens' page", () => {
  it("names no other origin: no Google link, no preconnect, no outside script", () => {
    const html = read("index.html");

    expect(html).not.toMatch(/googleapis|gstatic|preconnect/);
    expect(html).not.toMatch(/(?:href|src)\s*=\s*["']?(?:[a-z]+:)?\/\//i);
  });
});

describe("the bundled fonts", () => {
  it("are declared once each, for the families the stylesheets use, at the weights they use", () => {
    const faces = FONT_FACES.map((face) => [
      descriptor(face, "font-family")?.replace(/^(['"])(.*)\1$/, "$2"),
      descriptor(face, "font-style"),
      descriptor(face, "font-weight"),
    ]);

    expect(faces).toEqual(
      expect.arrayContaining([
        ["EB Garamond", "normal", "400"],
        ["Inter", "normal", "400"],
      ]),
    );
    expect(new Set(faces.map((face) => face.join(" "))).size).toBe(faces.length);
  });

  it("show the fallback text at once and swap the font in when it loads", () => {
    expect(FONT_FACES.length).toBeGreaterThan(0);
    for (const face of FONT_FACES) expect(descriptor(face, "font-display")).toBe("swap");
  });

  it("point every @font-face at a woff2 file inside the screens' folder", () => {
    const sources = FONT_FACES.flatMap((face) =>
      urls(descriptor(face, "src") ?? "").map((url) => ({ url, file: resolve(WEB, dirname(face.stylesheet), url) })),
    );

    expect(sources.length).toBe(FONT_FACES.length);
    for (const { url, file } of sources) {
      expect(url).not.toMatch(/^(?:[a-z]+:)?\/\//i);
      expect(url).toMatch(/\.woff2$/);
      expect(file.startsWith(`${WEB}${sep}`)).toBe(true);
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file).subarray(0, 4).toString("latin1")).toBe("wOF2");
    }
  });

  it("keep their licence beside them", () => {
    const folders = new Set(FONT_FACES.map((face) => dirname(face.stylesheet)));

    for (const folder of folders) {
      const licences = webFiles(join(WEB, folder)).filter((name) => /^OFL.*\.txt$/.test(name));
      expect(licences.length).toBeGreaterThanOrEqual(2);
      for (const licence of licences)
        expect(read(join(folder, licence))).toContain("SIL OPEN FONT LICENSE Version 1.1");
    }
  });

  it("are bundled by Vite, through a stylesheet the screens import", () => {
    const imported = [...read("main.tsx").matchAll(/^import\s+["']\.\/([^"']+\.css)["'];$/gm)].map((m) => m[1]);

    for (const face of FONT_FACES) expect(imported).toContain(face.stylesheet);
  });

  it("load nothing from outside the app in any stylesheet", () => {
    for (const stylesheet of STYLESHEETS) {
      const css = read(stylesheet);
      expect(css).not.toMatch(/@import/);
      for (const url of urls(css)) expect(url).not.toMatch(/^(?:(?!data:)[a-z][a-z0-9+.-]*:|\/\/)/i);
    }
  });
});
