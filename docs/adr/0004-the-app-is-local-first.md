---
status: accepted
date: 20.11.2026
---

# The app is local-first, on the admin's Mac

The admin's app (spec #44, map #2) runs as a local server on the admin's Mac with its screens in the browser. Before the release and install work (#78) was built, support asked whether v1 or v2 should instead become a browser-only app (a PWA with no local server) or a hosted web app, so that the build wouldn't need reworking later.

We decided the app stays local-first for v1 and v2. The admin installs it once, with support present, and from then on it updates itself. A PWA layer on the local server gives it a Dock icon and its own window.

## Decision

- **Where it runs.** A local server on the admin's Mac, as today. Support's CLI keeps running on support's Mac. Shared state stays in the program's Google account ([ADR 0001](0001-shared-state-lives-in-google.md)).
- **Install and updates.** One install with support present. After that the app updates itself from its public repo (#78, door 9).
- **The PWA layer.** A web manifest and an icon served by the local server, built in 78c. It adds a Dock icon and a window of its own. It doesn't move any work into the browser.
- **Still open.** Only the install method: a command pasted once, or a notarised `.pkg`. That choice touches 78e and the install script, nothing else.

## Considered options

- **Browser-only (a PWA with no local server).** The Amazon run drives Chromium with Playwright, the IBAN blackout runs OCR on the Mac before any scan is read (#48), and the reader calls the `claude` CLI. None of these can run inside a browser page.
- **A hosted web app.** A server off the Mac would hold the Google token and finance data, against [ADR 0002](0002-bank-identifiers-in-exports-and-sheet-only.md) and door 11. It needs an account, a budget and someone to keep it running, outside the organisation's Workspace (#6).

## Consequences

- A proposal to move to browser-only or hosted needs a new reason, such as the Amazon run, the blackout or the reader no longer needing the Mac.
- The admin's Mac must stay set up: Node, the app's data folder and its secrets ([ADR 0001](0001-shared-state-lives-in-google.md)). A new Mac means a new install with support, then signing in again.
- Releases and self-update are part of v1 (#78), so a fix reaches the admin without a visit.
