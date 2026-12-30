---
name: books-design-system
description: The Heritage Study design system for the ACU Int'l Books UI (Riding Green sidebar, antique cream paper, chocolate serif headings, brass details). Use when building, styling or reviewing any ACU Int'l Books UI, page, component or CSS, or when choosing colours, type, spacing, radii or shadows for it.
---

# ACU Int'l Books design system (Heritage Study)

Light theme only. Read these before writing any UI:

- `references/design-system.md`: principles, colour table with sources and contrast, type roles, component list, finance rules, imagery, do-nots.
- `references/tokens.css`: all tokens as CSS custom properties. Use `var(--token)`, never raw hex, px radii or shadows.
- `references/components.css`: base styles and component classes (`.sidebar`, `.nav-item`, `.card`, `.card--brass`, `.card--tile`, `.stat`, `.counts`, `.btn--primary`, `.link--arrow`, `.table`, `.tag`, `.state`, and so on). Reuse these before writing new CSS; extend the file when a component is missing.

## Rules to apply every time

1. Colour: cream canvas `#f2ebdd`, ivory cards `#f5eedc`, Riding Green `#263b2e` sidebar and primary buttons, chocolate `#63432f` headings, espresso `#4b3a2e` body text, navy `#26374b` links.
2. Brass, faded blue and saddle olive are never text (all under 3.5:1 on cream). Muted text uses walnut `#6b5e50`.
3. Type: EB Garamond for titles, body, nav and caps labels (11px, 0.18em tracking). Inter with tabular figures for amounts, dates and data. Pinyon Script for at most one decorative phrase per page. No bold.
4. Shape: 6px cards, 4px buttons, inputs and tags. The pill shape is only for the search field and avatars.
5. Elevation: flat ivory cards with a hairline border. Only `.popover` and `.modal` have shadows.
6. One `.card--brass` feature frame per page at most.
7. Money: right-aligned, tabular, explicit sign or ↑/↓. No red or green. The only status tints are the three month states, always beside their word: olive Done, blue Waiting, leather Needs You.
8. Charts: `--chart-1` to `--chart-6` in order, labelled with a legend and percentages.
9. Ornament (sketches, crests, photos) frames the data and is `aria-hidden`; it never carries information.

## Workflow

- The app keeps copies of `references/tokens.css` and `references/components.css` in `src/app/web/styles/` and imports tokens first. The skill's copies are the source of truth: change them here, then copy each file over, so the two stay identical.
- If a needed value is missing from the tokens, add a token to `references/tokens.css` and a line to `references/design-system.md`; do not hard-code it.
- Fonts are free Google Fonts (EB Garamond, Inter, Pinyon Script).
- Interface text follows `GLOSSARY.md`.
