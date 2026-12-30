// The bank's cash withdrawals that aren't on the Cash tab, at the top of the Cash page: the admin selects which to add, and
// says how much was cash where no bank file does. It draws what cash-waiting.ts says and decides nothing itself.

import { useEffect, useId, useRef } from "react";
import { CASH_CARD_WORDS, type CashCardView, type CashRowView } from "./cash-waiting";
import { ClickEnd, useEndFocus } from "./ClickEnd";
import { ReportButton } from "./StuckPanel";
import { ChangeLists } from "./Undo";
import { UndoStep } from "./UndoStep";
import type { CashClicks } from "./useCashWaiting";

export function CashWaiting({ cash }: { cash: CashClicks }) {
  const { view } = cash;
  return view && <Card view={view} cash={cash} />;
}

function Card({ view, cash }: { view: CashCardView; cash: CashClicks }) {
  const { rows, balances, notes, failure, add, progress, alert, result, lists, undo, step, ended } = view;
  const { title, lede } = CASH_CARD_WORDS;
  const titleId = useId();
  const whyId = useId();
  const end = useEndFocus(ended);
  const { stepTitle, undoButton } = useStepFocus(step !== null);
  return (
    <section className="card cash-waiting" aria-labelledby={titleId}>
      <h2 id={titleId} className="card-title">
        {title}
      </h2>
      {failure && (
        <div>
          <p className="notice" role="alert">
            {failure.message}
          </p>
          <ReportButton problemId={failure.problemId} links={cash.links} />
        </div>
      )}
      {rows.length > 0 && <p>{lede}</p>}
      {notes.map((note) => (
        <p key={note} className="notice">
          {note}
        </p>
      ))}
      {rows.length > 0 && <Rows rows={rows} cash={cash} />}
      {add && (
        <div className="cash-waiting__end">
          <dl className="cash-waiting__balances">
            {balances.map(({ label, amount }) => (
              <div key={label}>
                <dt className="label">{label}</dt>
                <dd className="amt">{amount}</dd>
              </div>
            ))}
          </dl>
          <button
            type="button"
            className="btn btn--primary"
            aria-disabled={add.inert || undefined}
            aria-describedby={add.why ? whyId : undefined}
            onClick={cash.add}
          >
            {add.label}
          </button>
        </div>
      )}
      {add?.why && (
        <p id={whyId} className="muted-note">
          {add.why}
        </p>
      )}
      {progress && step === null && (
        <p className="muted" aria-hidden="true">
          {progress}
        </p>
      )}
      <ClickEnd alert={alert} result={result} at={end} problemId={view.alertReport} links={cash.links} />
      <ChangeLists lists={lists} />
      {undo && (
        <div className="item-buttons">
          <button
            type="button"
            className="btn btn--secondary"
            aria-disabled={undo.inert || undefined}
            ref={undoButton}
            onClick={cash.undo}
          >
            {CASH_CARD_WORDS.undo}
          </button>
        </div>
      )}
      {step && <UndoStep step={step} title={stepTitle} onUndo={cash.undo} onCancel={cash.cancelUndo} />}
    </section>
  );
}

function Rows({ rows, cash }: { rows: readonly CashRowView[]; cash: CashClicks }) {
  const { columns } = CASH_CARD_WORDS;
  return (
    <table className="table cash-waiting__table">
      <thead>
        <tr>
          <th className="cash-waiting__select">
            <span className="only-spoken">{columns.select}</span>
          </th>
          <th>{columns.date}</th>
          <th className="num">{columns.amount}</th>
          <th className="num">{columns.cash}</th>
          <th className="num">{columns.fee}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <Row key={row.id} row={row} cash={cash} />
        ))}
      </tbody>
    </table>
  );
}

/** A withdrawal, and under it what has to be typed or looked at before it can be added. */
function Row({ row, cash }: { row: CashRowView; cash: CashClicks }) {
  const { id, date, amount, field, fee, selected, waits, note } = row;
  const { columns } = CASH_CARD_WORDS;
  const moreId = useId();
  const hasMore = note !== null || field !== null;
  return (
    <>
      <tr className={hasMore ? "cash-waiting__row cash-waiting__row--more" : "cash-waiting__row"}>
        <td className="cash-waiting__select">
          <input
            type="checkbox"
            checked={selected}
            aria-disabled={waits || undefined}
            aria-label={`${date}, ${amount}`}
            aria-describedby={hasMore ? moreId : undefined}
            onChange={(event) => waits || cash.select(id, event.target.checked)}
          />
        </td>
        <td className="amt">{date}</td>
        <td className="num" data-label={columns.amount}>
          {amount}
        </td>
        <td className="num" data-label={columns.cash}>
          {field ? <CashField row={row} field={field} onType={(text) => cash.type(id, text)} /> : row.cash}
        </td>
        <td className="num" data-label={columns.fee}>
          {fee}
        </td>
      </tr>
      {hasMore && (
        <tr className="cash-waiting__more">
          <td />
          <td colSpan={4} id={moreId}>
            {field && <p className="muted-note">{field.hint}</p>}
            {field?.refusal && <p className="field-refusal">{field.refusal}</p>}
            {note && <p>{note}</p>}
          </td>
        </tr>
      )}
    </>
  );
}

interface CashFieldProps {
  row: CashRowView;
  field: NonNullable<CashRowView["field"]>;
  onType: (text: string) => void;
}

function CashField({ row, field, onType }: CashFieldProps) {
  return (
    <input
      type="text"
      inputMode="decimal"
      className="input cash-waiting__cash"
      autoComplete="off"
      aria-label={`${CASH_CARD_WORDS.howMuch}, ${row.date}, ${row.amount}`}
      aria-invalid={field.refusal !== null || undefined}
      value={field.text}
      onChange={(event) => onType(event.target.value)}
    />
  );
}

/** Into the open undo, and back to its button when it is cancelled. */
function useStepFocus(isOpen: boolean) {
  const stepTitle = useRef<HTMLHeadingElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(isOpen);
  useEffect(() => {
    if (isOpen === wasOpen.current) return;
    wasOpen.current = isOpen;
    (isOpen ? stepTitle.current : undoButton.current)?.focus();
  }, [isOpen]);
  return { stepTitle, undoButton };
}
