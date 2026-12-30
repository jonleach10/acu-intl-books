Closes {tracker}#{issue-number}
<!-- {tracker} is the private tracker's owner/name: a bare number would point at this repo.
A PR that is one part of a ticket split into several (such as 65a of 65) says "Part of {tracker}#{issue-number}".
Only the PR that finishes the ticket says "Closes", so a part never closes the issue early.
No issue? Say in one line what asked for the change. -->

<!-- This repo is public: nothing from a real record goes here, counts from a run included.
Everything above the first folded section fits on one screen. Every heading stays:
"None." and "Built as specified." are full answers, so nothing hides by being left out.
Link code at the head commit, so the links stay right: {this repo's address}/blob/{commit}/{path}#L{n}-L{m} -->

## At a glance

|                     |                                                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Type**            | New feature, bug fix, refactoring, UI/UX improvement, change request, or docs or chore                                                                                |
| **Tier**            | Light (docs, CI, sandbox or tests only), Standard (behaviour changes, no door) or Deep (touches a door), and why in a few words                                       |
| **Doors**           | Each door's number and what it changes in a few words, or "None"                                                                                                      |
| **Matches spec?**   | "Yes", or how many differences and open calls                                                                                                                         |
| **Needs your call** | How many decisions wait for support, or "None"                                                                                                                        |
| **Checks**          | lint, typecheck: {result} · tests: {n} pass · review at {commit}: {n} found, {n} fixed, {n} declined · sandbox: {result} · test-copy run: clean, astray or not run    |
| **Not proved**      | What wasn't proved, or "Nothing"                                                                                                                                      |
| **Size**            | {n} files, +{n} / −{n} (about {n} of the changed lines are tests)                                                                                                     |

## Problem

<!-- One or two sentences, from the admin's or the finance contact's side: what was wrong or missing. -->

## Solution

<!-- At most five one-line bullets, from the user's side.
Never a file-by-file list, the history of review rounds or an implementation diary. -->

## Differs from the spec

<!-- Every place the build differs from the issue: a criterion not met, met another way, or moved
to another ticket. Write "Built as specified." when there are none. No issue? Say so in one line. -->

| Spec said | Built | Why |
| --------- | ----- | --- |

## Calls the spec left open

<!-- Design or behaviour decisions the issue didn't make, each with a link to its code.
Write "None." when there are none. -->

| Call | Where |
| ---- | ----- |

## Doors: read these

<!-- One block for each door in CLAUDE.md that this touches, or "None.". -->

### Door {n}: {name}

- **What changes:**
- **Read, in this order:** at most four places, each linked, with what it does
- **Tests that pin it:**
- **Safe because:**
- **Undo:**

## Needs your call

<!-- Decisions support makes before or after merging, each with a sentence of context.
An astray test-copy run whose cause can't go away goes here, with that cause. Write "None." when there are none. -->

<details>
<summary><b>Testing done</b></summary>

<!-- Agents must not open a PR without proof of testing. -->

- **Lint, typecheck, tests**: the result of each
- **Sandbox run**: the `sandbox:run` result, or "Not built yet", or "Not run"
- **Review** at {commit}: {n} findings, {n} fixed, {n} declined, or "Not run"
  - Declined: {finding}: {one-line reason}
- **Not tested**: what wasn't proved, or "Nothing"

</details>

<details>
<summary><b>Acceptance criteria</b></summary>

<!-- Copy the issue's criteria. Tick each one and say where it's proved.
No issue? Say so in one line. -->

- [ ]

</details>

<details>
<summary><b>Test-copy run</b>: {clean, astray or not run}</summary>

<!-- Support's dry run on the test copy, main against the branch. Required when the PR changes
what a tool writes, with its live run after a clean dry run. Otherwise not required: a tool change merges
on its tests, its logic on the fakes and the Google wrappers it calls against the stand-in; run one when
the change calls for it.
Clean: every run exits 0, and every Summary count that changes is one predicted here, in that direction.
Astray: anything else. The PR doesn't merge until the cause is found.
Not run: write "Not run" and leave the rest out.
Write the expected effect before the run. The counts themselves go on the ticket, never here. -->

- **Expected effect**: per tool, which Summary counts change and in which direction, such as "Needs you: down; Linked: up by the same; the rest equal"
- **Dry run**: the tools and flags, main against the branch, or "Not run"
- **Result**: clean or astray, with both Summaries on the ticket
- **Live run on the test copy**: done after a clean dry run, or not run
- **Production runs**: dry run, live, or none

</details>

<details>
<summary><b>Merge Danger</b>: release, rollback, order</summary>

<!-- What could go wrong once this merges. Doors go in their own section above.
A single "None" is fine when all three are none. -->

- **Release**: what a release to production changes, and whether this touches `manifest.ts`
- **Rollback**: how to undo this
- **Order**: other PRs or steps this depends on

</details>

## Proof

<!-- The commit the proof was taken at, then what applies: the sandbox run report for a
change to the code under the screens, and output for anything CI can't run. A UI-facing PR: sandbox:shots at the head commit,
its shots.md quoted, and the shots that show the change (the changed screen, in the state it
affects) attached with gh pr create --attach or gh pr edit --attach.
Fold any long report in a <details> block; keep the screenshots outside it.
Demo data only. Never a real report, manifest or picture of the real sheet.
Docs only: "Not UI-facing." -->

Taken at {commit}.
