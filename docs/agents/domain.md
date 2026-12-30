# Domain Docs

How an agent should use this repo's domain docs when exploring the code.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root. It defines the people, money, receipt and work terms.
- **`docs/architecture.md`**: the data (sheet, Drive, manifest, alias file, reports), the tools, the port-and-fake pattern, the invariants in §6 and the known rough edges in §7.
- **`docs/adr/`**: read ADRs that touch the area you're about to work in.

If a file is missing, **proceed silently**. Don't flag its absence, and don't suggest creating it upfront. A new ADR is written when a decision is actually made.

Decisions made before ADRs existed live in the private tracker (`docs/agents/issue-tracker.md`), in the comments of the map's tickets (map issue #2). Read the ticket's comments when your work touches one and you can open it.

## File structure

Single-context repo:

```
/
├── GLOSSARY.md
├── docs/
│   ├── architecture.md
│   └── adr/
│       └── 0001-<decision>.md
└── src/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as `GLOSSARY.md` defines it. Don't drift to synonyms the glossary lists under _Avoid_. Common ones:

- **Run**, not "sync", "job" or "monthly run".
- **Needs-attention item**, not "problem" or "issue".
- **Monthly cycle**, not "month close".
- **Labelled record**, not a bare "invoice" or "replacement receipt", for a document the program made itself.
- **Admin**, **finance contact** and **support** for the people. Never a real name. Tickets closed before 13.11.2026 use the old names; `GLOSSARY.md` says how they map.

If the concept you need isn't in the glossary yet, that's a signal. Either you're inventing language the project doesn't use (reconsider), or there's a real gap (say so in the PR).

## Flag ADR conflicts

If your output contradicts an existing ADR or a recorded decision on a map ticket, say so plainly rather than silently overriding it:

> _Contradicts ADR-0002 (bank identifiers stay in the stored exports and the finance sheet), but worth reopening because…_
