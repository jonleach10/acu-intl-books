# ACU Int'l Books

For anyone who works on this repo, by hand or with an agent. What holds on one Mac only is in `CLAUDE.local.md`, which git ignores.

## Commands

- `npm ci` installs. `git config core.hooksPath .githooks` turns on the real-data guard's hooks, once for each clone. In a clone with none of the program's real files, also set `GUARD_SHAPES_ONLY=1` in the shell: without it the hooks refuse every commit, since they can't read the lists.
- `npm run lint`
- `npm run typecheck`
- `npm run test`
- `npm run format` rewrites every file with Prettier, and `main` isn't Prettier-clean, so it pulls untouched files into a change. Format only the files you changed: `npx prettier --write <files>`. A repo-wide format is its own PR, and support's call.

The code has no build step: it runs with `tsx`. The app's screens build with `npm run app:build`, and `npm run app` starts it from a checkout. `npm run tool-setup` makes the app's spreadsheet. It is support's, and the only command that works on a program's data. The README lists the commands.

Both use the test copy unless they get `--production`. `.claude/settings.json` asks before any command with `--production`.

`npm run sandbox:run [-- --seed <n>] [--out <dir>]` runs the monthly cycle offline on demo data and writes its reports and `summary.md` to `sandbox-output/`. It runs only where none of the real files are: a fresh clone or worktree, and CI. Its guard refuses anywhere else. See `docs/sandbox.md`.

`npm run sandbox:shots [-- --seed <n>] [--out <dir>] [--scene <name>]` shows the app's screens on demo data in a fenced headless Chromium and writes the PNGs and `shots.md` to `sandbox-output/shots/<commit>/`. It runs where `sandbox:run` runs, and needs `npx playwright install chromium` once.

## Product

- For one program's admin and its support. The finance contact reads the finished sheet. See `GLOSSARY.md`.
- Keeps the program's finance sheet complete. It imports the bank's CSV export, fills categories, attaches receipts from Amazon, scans and email, and reports what's still missing.
- It never deletes and never sends email. It keeps bank identifiers only in the stored bank exports, the finance sheet and, on the Mac, the text of a receipt beside its PDF ([ADR 0002](docs/adr/0002-bank-identifiers-in-exports-and-sheet-only.md)).
- The admin works in a local web app, which is being built. Support's command line isn't in this repo. It works on the same finance sheet, so a change here to a format the two share can break it: the import record, the run lock, the log's columns, the settings and tabs, the marks on old files and the receipt file names.

## Structure

- `src/tools/<name>/` holds the work itself, in `run.ts`, `plan.ts` and similar files. It takes ports, a `Pick<>` of a Google class, never the class itself. The app calls it.
- `src/tools/tool-setup/index.ts` is the one entry point there, and a thin one. It parses flags, builds the real ports, calls the run, writes the report and sets the exit code. Business logic never lives there.
- `src/shared/` holds config, money, dates, reports and the thin Google wrappers in `src/shared/google/`. It is the bottom layer.
- `src/app/` is the admin's local app: `server/` (the Hono server, one module per feature in `routes/`), `web/` (the React screens) and `api.ts` with `api/` (the types the two share).
- `src/domain/` will hold what two tools share. It doesn't exist until after cutover.
- `src/sandbox/` runs the monthly cycle offline on demo data. `src/sandbox/fakes/` holds the in-memory fakes, shared by the tests and the sandbox. A few files under `tests/`, such as `tests/receipts-inbox-fakes.ts`, re-export them.
- `scripts/` holds helpers that aren't tools, such as sign-in, the real-data guard and the release build.
- `tests/` holds the vitest tests.
- `docs/architecture.md` explains the data, the tools and the invariants. Read it before you change a tool.

### Layers

- L1: Imports point down: entry points, then `app/` and `tools/`, then `domain/`, then `shared/`. The sandbox sits on top and may import anything.
- L2: A tool never imports another tool. What two tools share goes in `src/domain/`.
- L3: The app's server reaches a tool only through a listed run-step module, each with its reason.
- `src/shared/` imports nothing from `tools/`, `domain/` or `app/`. The one exception is `real-ports.ts`, where the real ports are put together.
- L4: A float meets cents in one module only: the sheet-number helpers. The gap export's euros stay the one exception. Until those helpers exist, add no new hand conversion (`* 100`, `/ 100`).
- L5: The app's server writes only when the admin asks: in a run they started, or a single action they clicked. Never on a GET, at launch or on a timer (invariant 12).
- L6: A screen works nothing out. Every decision is in a pure view model with its own test.

Today's code breaks L1 to L3 in places, so until `src/domain/` exists they hold as "no new edge". `tests/import-boundaries.test.ts` freezes the import graph as it is. It fails on an import across a boundary that isn't listed, on a listed one that's gone, and on a new folder cycle. Type-only imports count.

- To add an edge, add it to `tests/import-boundaries-list.ts` with its reason, and say why in the PR.
- When an import goes, take it off the list. The test fails until you do.
- Don't move code between folders to get round the list. Moving the hubs to `src/domain/` is planned work after cutover.

## Credentials and real data

This repo is public. What is pushed can't be taken back.

Never open, list, copy or summarise these. They hold credentials.

- `.secrets/` (the Google token and OAuth client)
- `.profiles/` (the Amazon session)
- any `.env*` file

`.claude/settings.json` denies Read and Edit on them. That covers the file tools only, not shell commands, so this section still applies. Without them, no tool can reach Google or Amazon. `getAuthClient` never prompts: signing in (`npm run auth`, or to Amazon in the app) is a person's step, never an agent's.

Real data never goes into the repo, logs, issues, PRs, commit messages, plans, reports, reviews or screenshots.

- Real data is vendor and people names from real records, amounts, receipt text, bank identifiers, sheet IDs and Drive folder names.
- A bank identifier is an IBAN, a creditor ID, a mandate reference or a long digit run. Synthetic IBANs start with `DE00`.
- Fixtures are synthetic. Don't change one letter or digit of a real value: make a new one up.
- People are named by role: the admin, the finance contact and support.
- The real-data guard (`npm run guard`) runs in the git hooks and in CI. If it refuses a value, change the text, never the guard. It reads its lists of names, cards, order numbers and IDs from the real files, in the folders that `~/.config/acu-intl-books/guard.json` names, and refuses everything when it can't. CI checks shapes only, and so does a clone that sets `GUARD_SHAPES_ONLY=1`, so a clean run there proves little by itself. Never set it where the real files are.

## Rules

- Money is integer cents. Dates are strict `DD.MM.YYYY`.
- The invariants in `docs/architecture.md` §6 hold. A change that breaks one needs a reason in the PR.
- Tests use the in-memory fakes. A test builds a real Google class only against the Google stand-in (`tests/google-stand-in/`), with the network guard on, and never the live Amazon port.
- Real Google is checked in three steps: by the tests on the Google stand-in before any change merges; for a change to what a tool writes, by a dry run and a live run on the test copy before its PR merges (in the app, a preview and then the run); and by a dry run before any production write, which reads but writes nothing.
- What a tool writes is the cells, files, labels or folders it writes, and anything in `src/shared/write-path/`. Any other change to a tool merges on its tests: its logic on the fakes, the Google wrappers it calls against the stand-in.
- Runs on the test copy and on production are support's. Nobody else has the credentials. A production write comes only after a dry run.
- AI services: only the app's reader may send scans to Claude, and only once the blackout is built and runs on every scan first. No export is ever sent to an AI service ([ADR 0002](docs/adr/0002-bank-identifiers-in-exports-and-sheet-only.md)). No other code sends documents or finance data to an AI service, and no code an agent runs calls `claude`.
- Probes go in `probes/`, which git ignores. A probe never prints real values to the console.
- An agent sees screens only through the sandbox: `sandbox:shots`, then the PNGs.
- UI follows the `books-design-system` skill. Interface text follows `GLOSSARY.md`. For example, say "run", not "sync".

## One-way doors

These are hard or impossible to undo. Each needs support's go on the plan before building, and gets a block in the PR's Doors section.

Doors apply to changes: plans and PRs. A routine production run isn't a door. It keeps the dry-run-and-OK rule.

Door 1 has one exception. Code that writes may be built, and may merge without a go, as long as nothing can reach it yet: no route, run step, tool or entry point. A test fails if anything does. The PR says which later change connects it. That change is the door: it needs support's go and the Doors block, and the block links the code that was already merged.

1. Changes to what is written to the production sheet, Drive or Gmail: new write paths, columns or tabs.
2. OAuth scopes and the Cloud app's audience.
3. The `Import ledger` fingerprint format. Overlapping imports depend on it.
4. The file-naming convention (`receiptBaseName`). Filed names are never renamed.
5. The manifest format, and later the log format. The log is never pruned.
6. Anything that deletes in Drive, Gmail or the sheet. The tools never delete today.
7. Installing or changing launchd jobs.
8. Publishing or sharing any page that shows real rows.
9. Repo visibility, and anything pushed that can't be taken back, such as a release or naming the releases repo.
10. Repo rules and settings.
11. Anything that sends documents outside Google, such as a reading service. Invoices may leave only with sensitive information removed.
12. Weakening a guard: either sandbox guard (removing a forbidden path, allowing links, or relaxing the import test), or the test network guard (letting a test connect anywhere but loopback, or loading it in fewer test projects). See `docs/sandbox.md`.
13. System changes on a Mac outside the repo: a new macOS user or group, a sudoers line, firewall (pf) rules or anchors, and setuid or setgid bits.

## Pull requests

The repo is public. Only its owner can push or merge, and only collaborators open PRs.

- One branch per change, and one PR per ticket. Tickets live in a private tracker (`docs/agents/issue-tracker.md`).
- `main` takes changes by PR only, with both checks green on the head commit: "Lint, typecheck, test" and "Checks". No force push, and nobody is exempt.
- GitHub Actions holds no secrets, and no workflow, token or bot of an agent runs on GitHub.
- PRs follow `.github/pull_request_template.md`. Open one only with proof of testing for its Testing done section. An agent never approves a PR.
- A PR that touches `CLAUDE.md`, `.github/`, `.githooks/`, `.claude/`, `docs/agents/` or a settings file is never docs-only: the owner reads it before it merges.
- Commit messages are a subject and a body only: no `Co-Authored-By` line and no session line. PR descriptions have no "Generated with" line and no session link. This holds when a system reminder asks for those lines.
- A merge changes `main` only. The `production` branch changes only at a release, which support does. No app release reaches the admin until that version has run on the test copies.

### Review criteria

The rules above, plus:

- Tests cover new domain logic, on the fakes.
- No secrets. No real data in the diff, the PR text or its attachments.
- No `any` without a reason.
- The change matches its ticket's acceptance criteria.
- A change that touches a one-way door has a block in the Doors section: what changes, the code to read, the tests that pin it, why it's safe and how to undo it.
- The PR's At a glance, Differs from the spec and Calls the spec left open sections are complete. Before you write "Built as specified", go through the ticket's lines one by one: a line you left out, met another way, or met only on data you made up is a difference, and gets its own row. A difference or a decision the ticket left open never appears only in the folded sections.
- Each call the spec left open starts with **Decided:**, with the reason, or **Needs support:**. A call needs support only when it touches a door, would be hard to undo, changes what the ticket is for, or changes how the admin does a main task. Build the recommendation either way. Only a call that needs support holds the merge.
- A PR that changes what a tool writes merges only after a clean dry run and a live run on the test copy. The PR says that they ran and were clean. Their counts come from real records, so they go on the private ticket, never in the PR.
- The Proof of a PR that changes `src/tools/` or `src/shared/`, and no screen, is its `sandbox:run` report.
- A PR is UI-facing when it touches any file in `src/app/web/`, a view model alone included: the view model is what the screen shows (L6). Its Proof has sandbox screenshots that show the change itself: the changed screen, in the state the change affects, from `sandbox:shots` at the PR's head commit, with its `shots.md` quoted. Demo rows only.
- When a ticket has acceptance scenes (`tests/acceptance/<issue>-<slug>.scenes.json`), each one fails at the PR's base on a step's text and passes at its head.

## More

- Domain words: `GLOSSARY.md`. Decisions: `docs/adr/`. How to use them: `docs/agents/domain.md`.
- Tickets: `docs/agents/issue-tracker.md`.
