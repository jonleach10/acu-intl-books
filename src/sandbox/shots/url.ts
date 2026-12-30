// The screenshot browser's request filter (docs/sandbox.md, stage 2; door 12): the browser may load the app on
// 127.0.0.1 at its port, and data: URLs, and nothing else. Pure, so it's tested without a browser.

/** The only host the browser may reach: the app's own loopback address, as listenOnLoopback binds it. */
const APP_HOST = "127.0.0.1";

/** True when the screenshot browser may load `url` from the app listening on 127.0.0.1 at `port`. */
export function isAllowedUrl(url: string, port: number): boolean {
  if (url.startsWith("data:")) return true;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === "http:" && parsed.hostname === APP_HOST && parsed.port === String(port);
}
