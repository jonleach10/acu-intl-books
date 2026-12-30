// What becomes of the admin's clicks on a month's page, pure: the same for an item's buttons (item-panel.ts) and for a
// bank line's Category and Tag (line-form.ts). One click goes at a time in the whole app. How it ended stays with what
// was clicked: under it while that is open on the page, and apart, at the top of its month's page, once it isn't. No DOM
// types here, so the tests run it on Node.

export const CLICK_GOING = "The app is still busy with your last click.";

/** A click, and what came of it. `E` is how one can end. */
export interface OneClick<E> {
  n: number;
  /** What was clicked: an item's ID or a bank line's key. */
  id: string;
  /** Its name. */
  what: string;
  /** Its month's key, for the page it is on; null for an item in no month. */
  month: string | null;
  /** Null while it is on its way. */
  end: E | null;
  /** It ended while its own page wasn't on screen, where an alert would say what went wrong. */
  elsewhere: boolean;
}

/** A page that shows them: a month's, by its key, or Months for the items in no month. */
export interface ClickPage {
  month: string | null;
}

export interface Clicks<C> {
  /** The newest click. */
  click: C | null;
  /** By ID, the ones before it that didn't go as asked. Each stays until it is closed, or clicked again. */
  kept: Readonly<Record<string, C>>;
  /** The page on screen; null for one that shows none of them. */
  page: ClickPage | null;
}

export const noClicks: Clicks<never> = { click: null, kept: {}, page: null };

type Ends<C> = Pick<Clicks<C>, "click" | "kept">;

/** Before this one is clicked: the newest click goes, unless it went wrong for another. */
export function makeWay<C extends OneClick<unknown>>(
  { click, kept }: Ends<C>,
  id: string,
  wentWrong: (click: C) => boolean,
): Ends<C> {
  const all = click !== null && wentWrong(click) ? { ...kept, [click.id]: click } : kept;
  return { click: null, kept: Object.fromEntries(Object.entries(all).filter(([of]) => of !== id)) };
}

/** What came of these clicks goes. One that is on its way stays. */
export function withoutEnds<C extends OneClick<unknown>>({ click, kept }: Ends<C>, goes: (click: C) => boolean) {
  return {
    click: click !== null && click.end !== null && goes(click) ? null : click,
    kept: Object.fromEntries(Object.entries(kept).filter(([, c]) => !goes(c))),
  };
}

export function endedAs<C extends OneClick<unknown>>(
  { page }: Pick<Clicks<C>, "page">,
  click: C,
  end: NonNullable<C["end"]>,
): C {
  return { ...click, end, elsewhere: page === null || page.month !== click.month };
}

/** The one's own click: the newest, or one that went wrong before that. */
export function clickOf<C extends OneClick<unknown>>({ click, kept }: Ends<C>, id: string): C | null {
  return click?.id === id ? click : (kept[id] ?? null);
}

/** A click is on its way: until its answer is here, nothing else is sent. */
export function isSending({ click }: Ends<OneClick<unknown>>): boolean {
  return click !== null && click.end === null;
}

/** What a click that is on its way says to whatever else has to wait for it; null when none is. */
export function sendingReason(state: Ends<OneClick<unknown>>): string | null {
  return isSending(state) ? CLICK_GOING : null;
}

/**
 * What a page draws by itself at its top, that of the newest click first: these aren't open anywhere on their page, and
 * how a click goes or ended mustn't go with them. `opened`: the IDs of those that are open there.
 */
export function clicksApart<C extends OneClick<unknown>>(
  { click, kept }: Ends<C>,
  { month, opened }: ClickPage & { opened: readonly string[] },
): { id: string; what: string }[] {
  const clicks = [...(click === null ? [] : [click]), ...Object.values(kept)];
  return clicks.flatMap(({ id, what, month: its }) => (its === month && !opened.includes(id) ? [{ id, what }] : []));
}
