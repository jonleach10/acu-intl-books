// The Cash page: every month with cash, from the shell's one read of GET /api/months, each opened in place. It draws what
// cash-page.ts says and decides nothing itself. What a month's cash is made of is Cash.tsx's, as on the month's own page,
// and what can be done with it ItemPanel.tsx's. The withdrawals that aren't on the Cash tab are CashWaiting.tsx's.

import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { CashParts, type CashPartsProps } from "./Cash";
import { CASH_PAGE_WORDS, type CashItem, cashItems, type CashMonthRow, cashPage, openedItem } from "./cash-page";
import { CashWaiting } from "./CashWaiting";
import { ItemApart, ItemDetails } from "./ItemPanel";
import { failureWords } from "./months-view";
import { LabelTag } from "./Slip";
import { StuckPanel, type StuckPanelLinks } from "./StuckPanel";
import type { CashClicks } from "./useCashWaiting";
import { type ItemClicks, usePageShown } from "./useItemClicks";
import type { KeptMonths } from "./useMonths";

interface CashPageProps {
  months: KeptMonths;
  /** The bank's withdrawals that aren't on the Cash tab. */
  waiting: CashClicks;
  /** Goes up when a run ends, here or elsewhere: what waits is read again. */
  readCount: number;
  /** What the admin can do with a month's cash: give it a label. */
  clicks: ItemClicks;
  links: StuckPanelLinks;
  onGo: CashPartsProps["onGo"];
  children?: ReactNode;
}

export function CashPage({ months, waiting, readCount, clicks, links, onGo, children }: CashPageProps) {
  const { read, readAgain, opened: readOnOpen } = months;
  useEffect(readOnOpen, [readOnOpen]);
  const { read: readWaiting, pageShown } = waiting;
  useEffect(readWaiting, [readWaiting, readCount]);
  useEffect(() => {
    pageShown(true);
    return () => pageShown(false);
  }, [pageShown]);
  const [open, setOpen] = useState<string | null>(null);
  const [seen, setSeen] = useState<CashItem[]>([]);
  const title = useRef<HTMLHeadingElement>(null);
  const page = read.state === "shown" ? cashPage(clicks.asRead(read.view), open) : null;
  const opened = page && openedItem(page);
  // An alert says how a click ended only where its item is open. With none open, the shell's status line does.
  usePageShown(clicks, opened?.page ?? "");
  const items = page ? cashItems(page, seen) : [];
  const press = (key: string) => {
    if (opened) clicks.putAway(opened.id);
    setSeen(items);
    setOpen(key === open ? null : key);
  };
  const apart = items.flatMap(({ id, page: month }) =>
    clicks.apart({ month, opened: opened ? [opened.id] : [] }).filter((item) => item.id === id),
  );
  const failure = failureWords(read);
  const problemId = (read.state !== "loading" && read.failure?.problemId) || null;
  return (
    <main className="main stack-lg">
      <div className="page-head">
        <div>
          <h1 className="title page-title" tabIndex={-1} ref={title}>
            {CASH_PAGE_WORDS.title}
          </h1>
          {page && <p className="lede">{page.lede}</p>}
        </div>
        {read.state !== "loading" && (
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => {
              readAgain();
              readWaiting();
            }}
          >
            {CASH_PAGE_WORDS.readAgain}
          </button>
        )}
      </div>
      {children}
      {read.state === "loading" && <p className="muted">{CASH_PAGE_WORDS.loading}</p>}
      {failure !== null && (
        <div>
          <p className="notice" role="alert">
            {failure}
          </p>
          <StuckPanel problemId={problemId} links={links} retry level={2} />
        </div>
      )}
      {page?.missing.map((says) => (
        <p key={says} className="notice">
          {says}
        </p>
      ))}
      {apart.map((item) => (
        <ItemApart key={item.id} item={item} clicks={clicks} title={title} />
      ))}
      <CashWaiting cash={waiting} />
      {page && (
        <section className="card" aria-label={CASH_PAGE_WORDS.months}>
          {page.rows.length === 0 ? (
            <p className="muted-note">{CASH_PAGE_WORDS.none}</p>
          ) : (
            <ul className="cash-months">
              {page.rows.map((row) => (
                <Month key={row.key} row={row} clicks={clicks} onGo={onGo} onPress={() => press(row.key)} />
              ))}
            </ul>
          )}
        </section>
      )}
    </main>
  );
}

const TINTS = { done: "state--done", waiting: "state--waiting", "needs-you": "state--needs" } as const;

interface MonthProps extends Pick<CashPageProps, "clicks" | "onGo"> {
  row: CashMonthRow;
  onPress: () => void;
}

function Month({ row, clicks, onGo, onPress }: MonthProps) {
  const { name, state, says, tag, open, item, cash, note } = row;
  const detailsId = useId();
  const parts = <CashParts {...cash} onGo={onGo} />;
  return (
    <li>
      <div className="cash-months__head">
        <h2 className="cash-months__name">
          <button
            type="button"
            className="link link-button fold-button"
            aria-expanded={open}
            aria-controls={open ? detailsId : undefined}
            onClick={onPress}
          >
            {name}
          </button>
        </h2>
        <span className={state.tint === null ? "muted-note" : `tag state ${TINTS[state.tint]}`}>{state.label}</span>
        {says && <span className="cash-months__says">{says}</span>}
        {tag && <LabelTag label={tag} />}
      </div>
      {open && (
        <div id={detailsId} className="cash-months__opened">
          {item ? (
            <ItemDetails id={item.id} name={item.name} words={item.words} on="open" clicks={clicks}>
              {parts}
            </ItemDetails>
          ) : (
            <>
              {note && <p className="muted-note">{note}</p>}
              {parts}
            </>
          )}
        </div>
      )}
    </li>
  );
}
