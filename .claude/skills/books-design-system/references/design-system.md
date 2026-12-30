# Design system: Heritage Study

An art-directed European publication that happens to be a well-organised finance tool. Light theme only. This is the visual language for the ACU Int'l Books UI.

Source: reference images that aren't in the repo (a palette list, a moodboard and four dashboard mockups).

Files:

- `tokens.css` (this folder): every colour, type, spacing, radius and shadow token as a CSS custom property.
- `components.css` (this folder): base styles and the component classes below. Requires `tokens.css`.

Import tokens first, then components.

## Principles

- **Heritage, refined, with personality.** Ralph Lauren gives the palette and the serif. The Ritz gives restraint: white linen, fine brass lines, generous spacing. The New Yorker gives the line sketches and editorial layout.
- Cream paper canvas, ivory cards with hairline borders, one dark Riding Green sidebar.
- Serif-led type. Use small-caps labels with wide tracking for structure, and a script face as a rare accent.
- Decoration (brass rules, sketches, photos, crests) frames the data. It never carries the data.
- Flat. Only popovers and modals have shadows.

## Colours

Source colours come from the reference images. Derived colours are not in the images; they were added to keep text contrast on cream.

| Token | Value | Source | Use |
|---|---|---|---|
| `--color-riding-green` | `#263b2e` | palette | Sidebar, primary buttons, progress fill |
| `--color-chocolate-leather` | `#63432f` | palette | Headings, card titles, chart series 2 |
| `--color-espresso` | `#4b3a2e` | moodboard | Body text |
| `--color-antique-cream` | `#f2ebdd` | palette | Page canvas |
| `--color-antique-ivory` | `#f5eedc` | moodboard | Cards, text on the sidebar |
| `--color-classic-navy` | `#26374b` | palette | Link text, focus ring, chart series 3 |
| `--color-saddle-olive` | `#858665` | palette | Chart series 1 (not text: 3.2:1) |
| `--color-sage` | `#7f8f6e` | moodboard | Illustration and sketch accents |
| `--color-light-olive` | `#a7b08b` | moodboard | Chart series 5, olive tag tint |
| `--color-faded-blue` | `#91a9b8` | palette | Link underline, row highlight, chart series 6 (not text: 2.1:1) |
| `--color-brass` | `#b29a69` | palette | Icons, fine rules, feature-card frame (not text: 2.3:1) |
| `--color-muted-brass` | `#c9ae7a` | moodboard | Crest, nav icons and dividers on the sidebar |
| `--color-walnut-muted` | `#6b5e50` | derived | Muted text, labels, dates (5.3:1 on cream) |
| `--color-parchment-rule` | `#ddd2be` | derived | Hairlines, card borders, table rules |
| `--color-green-raised` | `#34493b` | derived | Active nav item |

Text contrast on cream: espresso 9.0:1, chocolate 7.4:1, navy 10.4:1, walnut 5.3:1. Ivory on Riding Green is 10.3:1.

Month-state fills (`--state-done`, `--state-waiting`, `--state-needs`) are the olive, blue and leather tag tints under their own names. Espresso on them: 7.0:1 on Done (olive), 6.8:1 on Waiting (blue), 6.6:1 on Needs You (leather).

## Typography

| Role | Font | Size | Notes |
|---|---|---|---|
| Page title (`.title`) | EB Garamond 400 | 56px | Chocolate. One per page. |
| Script accent (`.script`) | Pinyon Script | 44px | Place name or motto under the title. At most one per page, decorative only. |
| Card title (`.card-title`) | EB Garamond 400 | 24px | Chocolate |
| KPI value (`.stat__value`) | EB Garamond 400 | 34px | Lining, tabular figures |
| Count tile value (`.count .stat__value`) | EB Garamond 400 | 30px (`--text-count`) | So five tiles fit in a row at 1280px |
| Body, nav, row text | EB Garamond 400 | 16px | Espresso |
| Label (`.label`) | EB Garamond 400 | 11px | Uppercase, 0.18em tracking, walnut |
| Data (`.data`, `.amount`, `.date`) | Inter 400 | 14px | Tabular figures |

No bold. Use size, caps and colour for hierarchy, and stop at weight 500. Load EB Garamond, Inter and Pinyon Script from Google Fonts, or self-host them.

## Components

| Class | Component |
|---|---|
| `.app`, `.sidebar`, `.main`, `.topbar`, `.grid` | Shell: 248px Riding Green sidebar, cream workspace, 12-column grid |
| `.sidebar__crest`, `.sidebar__divider`, `.nav-item` | Crest or monogram block, short brass rule, nav item (`aria-current="page"` for the active one) |
| `.card`, `.card__head` | Ivory card with hairline border; header row with title and a `.link--arrow` |
| `.card--brass` | Feature card with a double brass frame. At most one per page (a quote, today's date, a key figure). |
| `.card--tile` | Photo or sketch on one half, caps heading and `.link--caps` links on the other |
| `.stat`, `.stat__icon`, `.stat__value`, `.progress` | KPI tile: brass line icon, caps label, serif value, thin green progress bar |
| `.counts`, `.card.count`, `.count .note` | A row of count tiles that wraps: each a caps `.label`, a `.stat__value` and a muted note |
| `.btn .btn--primary` / `.btn--secondary` | Green filled / green outline. Small caps, 4px corners. |
| `.link`, `.link--arrow`, `.link--caps` | Navy link with faded-blue underline; "View all →" style; caps link list |
| `.input`, `.search` | Form field; pill search field with brass outline |
| `.table` (`.amount`, `.date` cells) | Hairline table, caps headers, tabular sans for numbers |
| `.date-badge` | Stacked month/day box |
| `.tag`, `.tag--blue`, `.tag--brass`, `.tag--leather` | Category tag: tinted fill, caps, espresso text |
| `.tag.state`, `.state--done`, `.state--waiting`, `.state--needs` | Month-state tag: Done, Waiting or Needs You, the word always shown |
| `.swatch` | Chart legend dot |
| `.popover`, `.modal` | The only shadowed surfaces |
| `.avatar` | 40px round photo or monogram |
| `.grain` | Optional paper grain on the canvas |

## Finance UI rules

- **Money:** right-aligned, Inter with tabular figures. Write amounts in the program's money format (its Settings, story 13), such as `€1,234.56`, in KPI tiles and tables alike. Show direction with an explicit sign or ↑/↓. No red or green. The only status tints are the three month states, always beside their word: olive Done, blue Waiting, leather Needs You.
- **Month states:** a month is Done, Waiting or Needs You. The word is always shown and the tint is a second cue only, so no reading depends on colour. A state tag sits only in a State column or a tile.
- **Over budget and errors:** chocolate text with a leading symbol, and the `.card--brass` feature card for the single most important callout. No red.
- **Charts:** use `--chart-1` to `--chart-6` in order, at most six series; fold the rest into "Other". Donuts get a 2px cream gap between segments. Thin rules only, no heavy gridlines. Always pair colour with a legend label and a percentage, so no reading depends on colour alone.
- **Categories:** each category keeps one tag tint everywhere (for example Utilities olive, Travel blue, Meals brass, Office Supplies leather).
- **Dense tables:** hairline rows and a faded-blue hover. No zebra stripes.

## Imagery and ornament

- Line sketches of buildings and streets, in sepia or sage ink, are preferred over decorative photos.
- Photos sit in `.card--tile` halves or a hero band, warm and slightly desaturated.
- Crests, laurels and monograms in muted brass, on the sidebar or a stamp. Keep them small.
- Mark all ornament `aria-hidden` or `alt=""`. Ornament never holds information.

## Do not

- Use brass, faded blue or saddle olive for text.
- Use more than one script phrase or one `.card--brass` per page.
- Add shadows to cards.
- Use pill buttons; the pill shape is only for the search field and avatars.
- Use red or green for money direction or status.
- Show a month-state tint without its word.
- Put grain on cards or tables.

## Tailwind

The UI does not use Tailwind yet. If it adopts Tailwind v4, copy the token blocks from `tokens.css` into an `@theme` block.
