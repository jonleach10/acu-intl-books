import { describe, expect, it } from "vitest";
import { isAllowedUrl } from "../src/sandbox/shots/url";

// The screenshot browser's request filter (Q133, door 12): only the app on 127.0.0.1 at its port, and data: URLs.
describe("isAllowedUrl", () => {
  const PORT = 4391;

  it.each([
    ["the app's page", "http://127.0.0.1:4391/"],
    ["a screen's asset", "http://127.0.0.1:4391/assets/index-abc123.js"],
    ["an API read with a query", "http://127.0.0.1:4391/api/months?x=1"],
    ["a data: image", "data:image/png;base64,iVBORw0KGgo="],
  ])("lets %s through", (_what, url) => {
    expect(isAllowedUrl(url, PORT)).toBe(true);
  });

  it.each([
    ["another port", "http://127.0.0.1:4310/"],
    ["the default port", "http://127.0.0.1/"],
    ["localhost by name", "http://localhost:4391/"],
    ["another loopback address", "http://127.0.0.2:4391/"],
    ["IPv6 loopback", "http://[::1]:4391/"],
    ["https to the app's address", "https://127.0.0.1:4391/"],
    ["a WebSocket to the app's address", "ws://127.0.0.1:4391/"],
    ["Google Fonts' stylesheet", "https://fonts.googleapis.com/css2?family=Inter"],
    ["Google Fonts' files", "https://fonts.gstatic.com/s/inter/v1/a.woff2"],
    ["Google's APIs", "https://sheets.googleapis.com/v4/spreadsheets/x"],
    ["Amazon", "https://www.amazon.de/"],
    ["a name that starts with the app's address", "http://127.0.0.1.example.org:4391/"],
    ["a blob: URL", "blob:http://127.0.0.1:4391/abc"],
    ["a file: URL", "file:///etc/hosts"],
    ["something that isn't a URL", "not a url"],
  ])("blocks %s", (_what, url) => {
    expect(isAllowedUrl(url, PORT)).toBe(false);
  });
});
