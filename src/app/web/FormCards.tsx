// Several Missing Receipt Forms at once, on a month's page: the bar under the bank lines that makes them for the ticked
// ones, and then their cards, one under another, with Approve All. It draws what form-view.ts says and decides nothing
// itself.

import { type RefObject, useEffect, useId, useRef } from "react";
import { FORM_WORDS, type FormCardsView, type FormClicks, type MakeBarView } from "./form-view";
import { FormCard, TypedWords } from "./MissingReceiptForm";
import { ReportButton } from "./StuckPanel";

/** Under the month's bank lines: how many are ticked, and the button that makes their forms. */
export function MakeBar({ bar, onMake }: { bar: MakeBarView; onMake: () => void }) {
  const saysId = useId();
  return (
    <div className="make-bar">
      <p id={saysId}>{bar.says}</p>
      <button
        type="button"
        className={bar.isPrimary ? "btn btn--primary" : "btn btn--secondary"}
        aria-disabled={bar.inert || undefined}
        aria-describedby={bar.inert ? saysId : undefined}
        onClick={() => (bar.inert ? undefined : onMake())}
      >
        {bar.label}
      </button>
    </div>
  );
}

interface FormCardsProps {
  view: FormCardsView;
  forms: FormClicks;
  /** Takes the focus once the cards are there. */
  title: RefObject<HTMLHeadingElement | null>;
}

export function FormCards({ view, forms, title }: FormCardsProps) {
  const { says, hint, reading, problem, apart, cards, isOne, all, note, back } = view;
  const whyId = useId();
  // A card that was read again can turn out to have no form any more. It goes to the others, and the focus with it.
  const none = useRef<HTMLHeadingElement>(null);
  const n = apart.length;
  const before = useRef(n);
  useEffect(() => {
    if (n > before.current && document.activeElement === document.body) none.current?.focus();
    before.current = n;
  }, [n]);
  return (
    <section className="form-cards" aria-label={FORM_WORDS.several} data-forms>
      <div>
        <h2 className="card-title page-title" tabIndex={-1} ref={title}>
          {FORM_WORDS.several}
        </h2>
        <p>{says}</p>
      </div>
      {reading && (
        <p className="muted-note" role="status">
          {reading}
        </p>
      )}
      {problem && (
        <div>
          <p className="notice" role="alert">
            {problem}
          </p>
          <button
            type="button"
            className="btn btn--secondary item-again"
            // The button goes while they are read.
            onClick={() => {
              title.current?.focus();
              forms.readCardsAgain();
            }}
          >
            {FORM_WORDS.tryAgain}
          </button>
          <ReportButton problemId={view.problemReport} links={forms.links} />
        </div>
      )}
      {apart.length > 0 && (
        <section className="form-cards__apart" aria-label={FORM_WORDS.none}>
          <h3 className="label page-title" tabIndex={-1} ref={none}>
            {FORM_WORDS.none}
          </h3>
          <ul>
            {apart.map(({ key, what, why, typed }) => (
              <li key={key}>
                <p className="form-card__files">{what}</p>
                <p>{why}</p>
                <TypedWords typed={typed} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {hint && <p className="muted-note">{hint}</p>}
      {cards.map((card) => (
        <FormCard key={card.key} view={card} forms={forms} isPrimary={isOne} />
      ))}
      <div className="make-bar">
        <div className="item-buttons">
          {all && (
            <button
              type="button"
              className="btn btn--primary"
              aria-disabled={all.inert || undefined}
              aria-describedby={whyId}
              // A key that is held down clicks again and again.
              onKeyDown={(event) => event.repeat && event.preventDefault()}
              onClick={forms.approveAll}
            >
              {FORM_WORDS.approveAll}
            </button>
          )}
          <button type="button" className="btn btn--secondary" onClick={forms.closeCards}>
            {back}
          </button>
        </div>
        <p id={whyId} className="muted-note">
          {all?.why}
        </p>
      </div>
      {note && <p className="muted-note">{note}</p>}
    </section>
  );
}
