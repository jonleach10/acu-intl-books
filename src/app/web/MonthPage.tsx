// A month's page: how much is left before it is done, its bank lines with a gap where something is missing, and the
// receipts with no bank line beside them, then the month's closed items, folded. Picking a receipt marks the lines it
// names. It draws what month-view.ts says and decides nothing itself. What can be done with an opened item is
// ItemPanel.tsx's, an opened line's Category and Tag are LineForm.tsx's, what the month's cash is made of is Cash.tsx's, and
// the Missing Receipt Forms are MissingReceiptForm.tsx's and, for several ticked lines at once, FormCards.tsx's.

import { Fragment, type MouseEvent, type ReactNode, type RefObject, useEffect, useReducer, useRef } from "react";
import type { MonthsView } from "../api";
import { CashParts } from "./Cash";
import { ClosedItems } from "./ClosedItems";
import { type FormClicks, type FormLine, formLineOf, linesToTick } from "./form-view";
import { FormCards, MakeBar } from "./FormCards";
import { ItemApart, ItemDetails } from "./ItemPanel";
import { LineForm, SaveApart } from "./LineForm";
import { FormApart, MissingReceiptForm } from "./MissingReceiptForm";
import { closedBy, type MonthReads, monthScreen } from "./month-press";
import {
  type CellView,
  type FoldView,
  MONTH_WORDS,
  type MonthPageView,
  type PageAction,
  pageAtFirst,
  pageReducer,
  type RowView,
  showLine,
  showOn,
} from "./month-view";
import { LabelTag, Slip } from "./Slip";
import { useClosedItems } from "./useClosedItems";
import { type ItemClicks, usePageShown } from "./useItemClicks";
import type { LineClicks } from "./useLineForm";

export interface MonthPageProps {
  view: MonthsView;
  /** The month the address asks for. */
  asked: string;
  clicks: ItemClicks;
  lines: LineClicks;
  forms: FormClicks;
  titleRef: RefObject<HTMLHeadingElement | null>;
  onBack: () => void;
  onReadAgain: () => void;
  /** A click on a link to another page. */
  onGo: (event: MouseEvent, address: string) => void;
  /** What every page says above its own. */
  notices: ReactNode;
}

export function MonthPage(props: MonthPageProps) {
  const { view, asked, clicks, lines, forms, titleRef, onBack, onReadAgain, onGo, notices } = props;
  const [state, dispatch] = useReducer(pageReducer, pageAtFirst);
  const { read: closedRead, readAgain: readClosed } = useClosedItems(asked, state.closed.open, view);
  const reads: MonthReads = { view: lines.asRead(clicks.asRead(view)), asked, closed: closedRead };
  const { page, closed, opened, lines: linesOpen } = monthScreen(reads, state);
  const press = (action: PageAction) => {
    const closes = closedBy(reads, state, action);
    closes.opened.forEach(clicks.putAway);
    closes.lines.forEach(lines.closed);
    closes.lines.forEach(forms.closed);
    dispatch(action);
  };
  usePageShown(clicks, asked);
  usePageShown(lines, asked);
  usePageShown(forms, asked);

  const { reopened } = clicks;
  const show = reopened === null || "noTab" in page ? null : showOn(page, reopened.id);
  const shown = useRef(0);
  useEffect(() => {
    if (reopened === null || show === null || shown.current === reopened.n) return;
    shown.current = reopened.n;
    dispatch(show);
  }, [reopened, show]);

  const actions = (
    <div className="tiles-head__actions">
      <button type="button" className="btn btn--secondary" onClick={onBack}>
        {MONTH_WORDS.back}
      </button>
      <button type="button" className="btn btn--secondary" onClick={onReadAgain}>
        Read Again
      </button>
    </div>
  );

  // The cards take the place of the bank lines, and the focus goes with the click to what is there now.
  const cards = forms.cards(asked, "noTab" in page ? "" : page.title);
  const cardsTitle = useRef<HTMLHeadingElement>(null);
  const left = useRef<HTMLParagraphElement>(null);
  const hasCards = cards !== null;
  const hadCards = useRef(hasCards);
  useEffect(() => {
    if (hadCards.current === hasCards) return;
    hadCards.current = hasCards;
    (hasCards ? cardsTitle : left).current?.focus();
  }, [hasCards]);

  if ("noTab" in page) {
    return (
      <main className="main stack-lg">
        <div className="page-head">
          <h1 className="title page-title" tabIndex={-1} ref={titleRef}>
            Months
          </h1>
          {actions}
        </div>
        {notices}
        <p className="notice">{page.noTab}</p>
      </main>
    );
  }

  const toTick = linesToTick(page, asked);
  const bar = forms.bar(
    toTick.map((line) => line.key),
    linesOpen.length > 0,
  );
  const pickLoose = page.loose.length > 0;
  const beside = pickLoose || page.others.length > 0;
  const head = (
    <div className="page-head">
      <div>
        <h1 className="title page-title" tabIndex={-1} ref={titleRef}>
          {page.title}
        </h1>
        <p className="lede">{page.lede}</p>
      </div>
      {actions}
    </div>
  );
  if (cards) {
    return (
      <main className="main stack-lg">
        {head}
        {notices}
        <FormCards view={cards} forms={forms} title={cardsTitle} />
      </main>
    );
  }
  return (
    <main className="main stack-lg">
      {head}
      {notices}
      <Finish finish={page.finish} at={left} />
      {page.missing && <p className="notice">{page.missing}</p>}
      {/* Always there, so a screen reader says what a picked receipt marks. */}
      <p className="only-spoken" role="status">
        {page.marks}
      </p>

      {clicks.apart({ month: asked, opened }).map((item) => (
        <ItemApart key={item.id} item={item} clicks={clicks} title={titleRef} />
      ))}
      {forms.apart({ month: asked, opened: linesOpen, onPage: (key) => showLine(page, key) !== null }).map((form) => {
        const showIt = showLine(page, form.id);
        const onShow = showIt && (() => press(showIt));
        return <FormApart key={form.id} form={form} forms={forms} onShow={onShow} title={titleRef} />;
      })}
      {[lines, lines.offers].map((of, i) =>
        of.apart({ month: asked, opened: linesOpen }).map((save) => {
          const showIt = showLine(page, save.id);
          const onShow = showIt && (() => press(showIt));
          return (
            <SaveApart
              key={`${i} ${save.id}`}
              save={save}
              lines={of}
              links={lines.links}
              onShow={onShow}
              title={titleRef}
            />
          );
        }),
      )}

      <div className={beside ? "desk" : undefined}>
        <Ledger
          page={page}
          clicks={clicks}
          lines={lines}
          forms={forms}
          month={asked}
          bar={bar && <MakeBar bar={bar} onMake={() => forms.makeForms(toTick, asked)} />}
          onLine={(key, fold) => press({ type: "line", key, in: fold })}
          onItem={(id) => press({ type: "on-line", id })}
          onFold={(fold) => press({ type: "fold", fold })}
          onGo={onGo}
        />
        {beside && (
          <div className="stack-lg">
            {pickLoose && (
              <Slips heading={MONTH_WORDS.loose} count={page.loose.length}>
                {page.loose.map((slip) => (
                  <Slip
                    key={slip.key}
                    slip={slip}
                    torn
                    clicks={clicks}
                    onPress={() => press({ type: "pick", key: slip.key, folds: slip.folds })}
                  />
                ))}
              </Slips>
            )}
            {page.others.length > 0 && (
              <Slips heading={MONTH_WORDS.others} count={page.others.length}>
                {page.others.map((slip) => (
                  <Slip
                    key={slip.key}
                    slip={slip}
                    clicks={clicks}
                    onPress={() => press({ type: "pick", key: slip.key, folds: [] })}
                  />
                ))}
              </Slips>
            )}
          </div>
        )}
      </div>
      <ClosedItems
        view={closed}
        clicks={clicks}
        onFold={() => press({ type: "closed" })}
        onItem={(key) => press({ type: "closed-item", key })}
        onReadAgain={readClosed}
      />
    </main>
  );
}

/** `at`: takes the focus once the cards of several forms are closed. */
function Finish({ finish, at }: { finish: MonthPageView["finish"]; at: RefObject<HTMLParagraphElement | null> }) {
  return (
    <div>
      <p className="finish__words" tabIndex={-1} ref={at}>
        <span className="finish__big">{finish.big}</span> <span>{finish.rest}</span>
      </p>
      {finish.lines && (
        <>
          <div className="progress" aria-hidden="true">
            <span style={{ width: `${finish.donePercent}%` }} />
          </div>
          <p className="muted-note finish__lines">{finish.lines}</p>
        </>
      )}
    </div>
  );
}

function Slips({ heading, count, children }: { heading: string; count: number; children: ReactNode }) {
  return (
    <section aria-label={heading}>
      <h2 className="label slips__head">
        {heading}, {count}
      </h2>
      <ul className="slips">{children}</ul>
    </section>
  );
}

interface LedgerProps {
  page: MonthPageView;
  clicks: ItemClicks;
  lines: LineClicks;
  forms: FormClicks;
  /** The month's key. */
  month: string;
  /** `fold`: the one it is in, or null for none. */
  onLine: (key: string, fold: FoldView["fold"] | null) => void;
  /** One of the open line's items was chosen. */
  onItem: (id: string) => void;
  onFold: (fold: FoldView["fold"]) => void;
  /** Under the lines, what makes the forms of the ticked ones. */
  bar: ReactNode;
  onGo: MonthPageProps["onGo"];
}

/** The page of the month's bank lines: those with a gap, then the folds of the ones that wait and the finished ones. */
function Ledger({ page, onFold, bar, ...rest }: LedgerProps) {
  const { columns } = MONTH_WORDS;
  if (page.gaps.length === 0 && page.folds.length === 0) return null;
  return (
    <section className={`card ledger${page.finish.done ? " card--brass" : ""}`} aria-label="Bank Lines">
      <table className="table">
        {page.heads && (
          <thead>
            <tr>
              <th className="ledger__date">{columns.date}</th>
              <th className="ledger__line">{columns.line}</th>
              <th className="num ledger__amount">{columns.amount}</th>
              <th className="ledger__category">{columns.category}</th>
              <th className="ledger__receipt">{columns.receipt}</th>
            </tr>
          </thead>
        )}
        {page.gaps.length > 0 && (
          <tbody>
            <Rows rows={page.gaps} fold={null} {...rest} />
          </tbody>
        )}
        {page.folds.map(({ fold, label, note, open, rows }) => (
          <tbody key={fold} className="ledger__quiet">
            <tr className="ledger__fold" onClick={() => onFold(fold)}>
              <td colSpan={5}>
                <span>
                  {/* The whole row takes the click. The button is for the keyboard, and its click comes up to the row. */}
                  <button type="button" className="link link-button fold-button" aria-expanded={open}>
                    {label}
                  </button>
                  {note && <span className="ledger__note"> {note}</span>}
                </span>
              </td>
            </tr>
            {open && <Rows rows={rows} fold={fold} {...rest} />}
          </tbody>
        ))}
      </table>
      {bar}
    </section>
  );
}

interface RowsProps extends Omit<LedgerProps, "page" | "onFold" | "bar"> {
  rows: RowView[];
  fold: FoldView["fold"] | null;
}

function Rows({ rows, fold, clicks, lines, forms, month, onLine, onItem, onGo }: RowsProps) {
  const { columns } = MONTH_WORDS;
  /** The admin opened a Missing Receipt Form on the line: it has the primary button, whatever else the line has. */
  const hasForm = ({ lineKey, noReceipt }: RowView) => lineKey !== null && !!forms.line(lineKey, noReceipt)?.hasPrimary;
  return rows.map((row) => (
    <Fragment key={row.key}>
      <tr className={row.marked ? "ledger__marked" : undefined} onClick={() => onLine(row.key, fold)}>
        <td className="ledger__date">
          {row.tick && <Tick line={formLineOf(row, row.lineKey!, month)} forms={forms} />}
          {row.date && <CellHead words={columns.date} />}
          <span className="amt">{row.date}</span>
        </td>
        <td className="ledger__line">
          <CellHead words={columns.line} />
          <span>
            <button type="button" className="link link-button" aria-expanded={row.open}>
              {row.name}
            </button>{" "}
            {row.tag && <LabelTag label={row.tag} />}
            {/* Two items of one kind have the same words. */}
            {row.notes.map((note, n) => (
              <span key={`${n} ${note}`} className="month-note">
                {note}
              </span>
            ))}
          </span>
        </td>
        <td className="num ledger__amount">
          <CellHead words={columns.amount} />
          {row.amount}
        </td>
        <td>
          {row.category && (
            <>
              <CellHead words={columns.category} />
              <Cell cell={row.category} />
            </>
          )}
        </td>
        <td>
          <CellHead words={columns.receipt} />
          {row.receipt.map((cell) => (
            <Cell key={cell.kind} cell={cell} />
          ))}
        </td>
      </tr>
      {row.open && (
        <tr className="run-details">
          <td colSpan={5}>
            <div className="line-opened">
              {row.lineKey && <LineForm line={row.lineKey} name={row.name} lines={lines} isQuiet={hasForm(row)} />}
              {row.notSet && <p className="muted-note">{row.notSet}</p>}
              {row.opened && (
                <ItemDetails
                  id={row.id}
                  name={row.name}
                  words={row.opened}
                  on="open"
                  clicks={clicks}
                  lines={lines}
                  tabs={row.items}
                  onTab={onItem}
                >
                  {row.cash && <CashParts {...row.cash} onGo={onGo} />}
                </ItemDetails>
              )}
              {row.lineKey && (
                <MissingReceiptForm
                  line={formLineOf(row, row.lineKey, month)}
                  noReceipt={row.noReceipt}
                  forms={forms}
                />
              )}
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  ));
}

/** A line's tick. Its cell takes the click for itself: anywhere else on the row, a click opens the line. */
function Tick({ line: { key, what }, forms }: { line: FormLine; forms: FormClicks }) {
  return (
    <label className="tick" onClick={(event) => event.stopPropagation()}>
      <input type="checkbox" aria-label={what} checked={forms.isTicked(key)} onChange={() => forms.tick(key)} />
    </label>
  );
}

/** A cell's own head, shown and said where the window is too narrow for the columns' (app.css). */
function CellHead({ words }: { words: string }) {
  return (
    <>
      <span className="ledger__head">{words}</span>{" "}
    </>
  );
}

function Cell({ cell }: { cell: CellView }) {
  if (cell.kind === "words") return <span>{cell.text}</span>;
  return <span className={cell.kind === "fits" ? "hole hole--fits" : "hole"}>{cell.text}</span>;
}
