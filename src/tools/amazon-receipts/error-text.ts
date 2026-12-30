// An error's message for reports. Playwright appends a "Call log:" with the request headers, session
// cookies included, so everything from there on is dropped.

export function errorText(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const cut = message.indexOf("Call log:");
  return (cut >= 0 ? message.slice(0, cut) : message).trim();
}
