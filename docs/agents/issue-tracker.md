# Issue tracker: GitHub, in a private repo

Tickets and specs for this repo live as GitHub issues in a separate, private repo. Issues are off here. A number such as #53 in the docs or the code is a ticket there. Use the `gh` CLI for all operations.

- **Name the tracker in every call.** Run inside a clone of this repo, `gh` would talk to this repo, so every `gh issue` call takes `--repo <tracker>`, and every `gh api` path names it. `CLAUDE.local.md` says which repo it is.
- **In a PR, write the ticket as `<tracker>#53`**, in full. A bare `#53` would point at this repo's own number 53.
- A ticket never holds real data, though the tracker is private. No IBANs or other bank identifiers, no amounts, vendor names or receipt text from real records, no sheet IDs and no Drive folder names. Name people by role: the admin, the finance contact and support.
- **Counts from a test-copy run go on the ticket, never in a public PR.** The PR says only that the run was done and clean.

## Conventions

- **Bodies go in a file.** The gh text check (`.claude/hooks/gh-text-check`) runs before every Bash call and refuses an inline `--body`, `-b`, `-f body=` or heredoc body: it checks the file gh posts. Write the body with the Write tool in one call, then post it in the next. A title, a `--comment` and other short fields are checked as typed, so write them out plainly, with no `$` or backticks.
- **Create an issue**: `gh issue create --repo <tracker> --title "..." --body-file <file>`.
- **Read an issue**: `gh issue view <number> --repo <tracker> --json number,title,body,labels,comments`. Older tickets keep decisions in their comments, so read them too.
- **List issues**: `gh issue list --repo <tracker> --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with `--label` and `--state` filters as needed.
- **Make an issue a sub-issue of a parent**: `gh issue create --repo <tracker> --parent <parent> ...`, or `gh issue edit <parent> --repo <tracker> --add-sub-issue <child>` afterwards. Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Read blockers and sub-issues**: `gh issue view` with `--jq` fails on these. Use `gh api repos/<tracker>/issues/<n>` instead.
- **Comment on an issue**: `gh issue comment <number> --repo <tracker> --body-file <file>`
- **Apply or remove labels**: `gh issue edit <number> --repo <tracker> --add-label "..."` or `--remove-label "..."`
- **Close**: `gh issue close <number> --repo <tracker> --comment "..."`

## Designing a ticket

A ticket is designed with support, and the design is written into the issue body. No plan file is written ahead. Whoever builds it plans at build time.

The body has these headings, in this order. Every heading stays: "None." is a full answer, so a gap can't hide by being left out.

- **At a glance**: two short paragraphs, **What it does** and **Why we need it**, 2 to 4 sentences each.
- **Problem**: what is wrong or missing.
- **What the admin will see**: for a screen, also the order of every list, the empty, loading and error states, the words on it and what each control does. Say only what `GLOSSARY.md` and the `books-design-system` skill don't already settle.
- **What done looks like**: one checkable line for each thing the work must do. The review and the tests go by these lines. Leave out a line about what the work leaves alone when a Not in scope entry says the same: no test can fail without it. One that must stay, such as "leaves `x` unchanged", is shown only by the diff, and the review judges it from the diff.
- **Not in scope**: what to leave alone.
- **One-way doors**: each door from `CLAUDE.md` and what it changes.
- **What later tickets depend on**: names, formats or behaviour they will build on.
- **Support's answers**: each question with its options and the answer, so the answer reads on its own.

An app ticket sits in its milestone.

The design is done when every heading is filled. A ticket that isn't there yet carries `waiting: design`. A later decision goes into the body too, never only into a comment.

## How a ticket is worked

- The body, the parent's body and support's answers are the spec.
- Every line under "What done looks like" is met. A line that can't be met stops the work and goes to support. It is never listed as a difference and called done.
- The work also stops for a one-way door, for a refused step it can't finish without, and for a choice no written source settles that is hard to undo.
- Any other open choice is the builder's. It builds it and lists it in the PR under "Calls the spec left open".
- At a stop, the builder first finishes everything else and asks all its questions at once, each with options and a recommendation. It builds the recommended option while it waits, except a one-way door, which isn't built before the go.
- A choice the admin will see, made while building, is a gap in the design. Support reads these before a release. A kind that repeats becomes a new prompt under its heading above.
- A ready ticket may be split once, into two pieces, for an easier build. Every "What done looks like" line goes, word for word, into exactly one piece, and nothing is added. A choice the design didn't settle stops the work and goes to support. Each piece is a sub-issue of the original, in its milestone, titled "(part 1 of 2)" or "(part 2 of 2)", and follows the shape above, with its other headings reading "See #N." Its Not in scope names the other piece. The original stays open as the parent and closes when both pieces merge. A piece's spec is its body, the original's body and the original's parent's body, and its own lines are its ticket lines. A piece is never split again.

## Labels

- The map and its tickets use the `wayfinder:*` labels below. Keep them.
- `waiting: support`: the ticket waits for support's answer or go, such as a plan's open questions or a door's go. Add it when a ticket stops on support, and remove it once support answers.
- `waiting: design`: the design isn't in the issue yet. Don't build it. Remove it once the design is done, as "Designing a ticket" says.
- `ready-for-agent`: support's word that an agent can build this ticket. Support adds it, or tells a session to for that ticket. No agent adds it by itself, even when a skill of support's says to. A ticket carries it only when its design is done, it has no `waiting:` label and it opens no one-way door. If one of those stops being true, take the label off and say why in a comment.
- There's no triage label. Don't create one.
- A `type:` label set comes later, with the cross-project label policy. Until then, don't create labels other than the ones named here.

## Milestones

While the app is being built, each build ticket sits in one milestone: a demoable step of the app, in build order. Closed tickets stay in theirs, so a milestone's open and closed counts show how far the step has got.

| Milestone           | What it covers                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| M1 Foundations      | Ports, the program as a value, the tool spreadsheet, Settings, the run lock, the log and one write path                   |
| M2 Months and items | Month status and tiles, the needs-attention list and the item store, and undo                                             |
| M3 Bank in          | Bank import from the app, undo an import, vendor rules and Categories, setting a Category                                 |
| M4 Receipts in      | Scans and emails in, free reading, the blackout, auto-file, Claude's reading, correcting a reading and the no-row actions |
| M5 Cash and records | Cash receipts and the cash balance, labelled records, the Missing Receipt Form, reimbursable charges                      |
| M6 Checks           | Amazon proposals, duplicates and missing chips, sharing checks, recheck a month                                           |
| M7 Ship             | Support, release and install, cutover to production, access before cutover                                                |

- A new build ticket gets the milestone of the step it belongs to: `--milestone "<title>"` on `gh issue create` or `gh issue edit <n>`.
- The map (#2), the spec (#44), and research, grilling and decision tickets get none.
- See where a step stands: `gh issue list --repo <tracker> --milestone "<title>" --state all`.
- Releases to production aren't milestones yet. That changes once releases start.

## Closing an issue from a PR

`Closes <tracker>#<n>` in a PR's body closes the ticket when the PR merges, but only when whoever merges may write to the tracker. Check it after the merge, and close it by hand if it's still open.

A ticket built in several PRs (such as 65a and 65b) closes only with the last one. Every other part says `Part of <tracker>#<n>` at the top of its PR body, never `Closes`, `Fixes` or `Resolves`, which GitHub reads as closing keywords when the PR merges. The PR template says the same.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests.)_

## When a skill says "publish to the issue tracker"

Create a GitHub issue in the tracker, never in this repo.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

Support's own skill for the map works by these. The **map** is a single issue with **child** issues as tickets. The app's map is #2. Every call below takes `--repo <tracker>` too.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (see **Make an issue a sub-issue of a parent**). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`, `prototype`, `grilling` or `task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: GitHub's native issue dependencies. Add an edge with `gh api --method POST repos/<tracker>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric database id (`gh api repos/<tracker>/issues/<n> --jq .id`, not the `#number` or `node_id`). GitHub reports `issue_dependencies_summary.blocked_by`, which counts open blockers only. Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Frontier query**: list the map's open children, drop any with an open blocker or an assignee, and take the first in map order.
- **Claim**: `gh issue edit <n> --add-assignee @me`, the session's first write.
- **Resolve**: `gh issue comment <n> --body-file <answer file>`, then `gh issue close <n>`, then add a short pointer (gist and link) to the map's Decisions-so-far. A decision that settles a map ticket also gets an ADR in `docs/adr/` (see `docs/agents/domain.md`).
