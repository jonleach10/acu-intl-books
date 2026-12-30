// The Missing Receipt Form of a bank line: the question under an opened line that has no receipt, the form's card, what came
// of filing it with its undo, and the question before what was typed goes. It draws what form-view.ts says and decides
// nothing itself.

import { type RefObject, useEffect, useId, useRef } from "react";
import type { FormField } from "../api";
import { Notes, Refusal } from "./ChoiceField";
import { ClickEnd, useEndFocus } from "./ClickEnd";
import {
  type CardView,
  type DiscardQuestion,
  type FieldView,
  FORM_WORDS,
  type FormApart as Apart,
  type FormClicks,
  type FormLine,
  type FormView,
} from "./form-view";
import { ReportButton } from "./StuckPanel";
import { ChangeLists } from "./Undo";
import { UndoStep } from "./UndoStep";

interface MissingReceiptFormProps {
  line: FormLine;
  /** The line has no receipt. */
  noReceipt: boolean;
  forms: FormClicks;
}

/** What stands under an opened bank line that has no receipt, or whose form was made. */
export function MissingReceiptForm({ line, noReceipt, forms }: MissingReceiptFormProps) {
  const askId = useId();
  const ask = useRef<HTMLParagraphElement>(null);
  const view = forms.line(line.key, noReceipt);
  if (view === null) return null;
  const choice = (kind: "lost" | "never", label: string, isOn: boolean) => (
    <button type="button" className="choice" aria-pressed={isOn} onClick={() => forms.choose(line, kind)}>
      {label}
    </button>
  );
  return (
    <div className="receipt-form" data-forms>
      {view.ask && (
        <div className="receipt-form__ask" role="group" aria-labelledby={askId}>
          <p id={askId} className="receipt-form__question" tabIndex={-1} ref={ask}>
            {FORM_WORDS.ask}
          </p>
          <div className="item-buttons">
            {choice("lost", FORM_WORDS.lost, view.ask.lost)}
            {choice("never", FORM_WORDS.never, view.ask.never)}
          </div>
          {/* Always there, so a screen reader says it once it is chosen. */}
          <p className="receipt-form__never" role="status">
            {view.ask.neverSays}
          </p>
        </div>
      )}
      {view.form && (
        <FormCard
          view={view.form}
          forms={forms}
          isPrimary
          onCancel={() => {
            forms.cancel(line.key);
            ask.current?.focus();
          }}
        />
      )}
    </div>
  );
}

interface FormCardProps {
  view: FormView;
  forms: FormClicks;
  /** Its Approve is the page's one primary button. */
  isPrimary: boolean;
  /** For a form by itself; the cards of several close together. */
  onCancel?: () => void;
}

/** A form's card, or what came of it. */
export function FormCard({ view, forms, isPrimary, onCancel }: FormCardProps) {
  const { key, what, reading, problem, noForm, typed, card, found, readAgain, alert, result, notes, lists } = view;
  const { progress, undo, step } = view;
  const whyId = useId();
  const isAlone = onCancel !== undefined;
  const places = useFormFocus(view);
  // The button goes while the card is read, and with it the focus, also when it can't be read this time either.
  const readIt = () => {
    places.title.current?.focus();
    forms.readAgain(key);
  };
  return (
    <section className="undo-box form-card" aria-label={isAlone ? FORM_WORDS.title : what} ref={places.card}>
      <h3 className="undo-box__title" tabIndex={-1} ref={places.title}>
        {isAlone ? FORM_WORDS.title : what}
      </h3>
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
          <button type="button" className="btn btn--secondary item-again" onClick={readIt}>
            {FORM_WORDS.tryAgain}
          </button>
          <ReportButton problemId={view.problemReport} links={forms.links} />
        </div>
      )}
      {noForm && <p className="notice">{noForm}</p>}
      <TypedWords typed={typed} />
      {/* Always there, so a screen reader says it. */}
      <p className="muted-note form-card__found" role="status">
        {found}
      </p>
      {card && (
        <Card
          view={card}
          name={isAlone ? null : what}
          places={places}
          onType={(field, text) => forms.type(key, field, text)}
          onPaidBy={(paidBy) => forms.pickPaidBy(key, paidBy)}
          onIsPayment={(isPayment) => forms.sayPayment(key, isPayment)}
        />
      )}
      {step && (
        <UndoStep
          step={step}
          title={places.step}
          onUndo={() => forms.undo(key)}
          onCancel={() => forms.cancelUndo(key)}
        />
      )}
      <div className="line-form__end">
        <ClickEnd
          alert={result === null ? alert : null}
          result={result}
          at={places.end}
          problemId={view.alertReport}
          links={forms.links}
        />
        {undo && (
          <button
            type="button"
            className="btn btn--secondary"
            aria-disabled={undo.inert || undefined}
            aria-describedby={undo.why ? `${whyId}-undo` : undefined}
            ref={places.undo}
            onClick={() => forms.undo(key)}
          >
            <Named label={FORM_WORDS.undo} name={isAlone ? null : what} />
          </button>
        )}
      </div>
      {undo?.why && (
        <p id={`${whyId}-undo`} className="muted-note">
          {undo.why}
        </p>
      )}
      {result !== null && alert && (
        <div>
          <p className="notice" role="alert">
            {alert}
          </p>
          <ReportButton problemId={view.alertReport} links={forms.links} />
        </div>
      )}
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
      <ChangeLists lists={lists} />
      {/* The shell's status line says it to a screen reader. */}
      {view.stoppedRun && <p className="notice">{view.stoppedRun}</p>}
      {card?.second && <p className="form-card__second">{card.second}</p>}
      {(card || isAlone) && (
        <div className="item-buttons">
          {card && (
            <>
              <button
                type="button"
                className={isPrimary ? "btn btn--primary" : "btn btn--secondary"}
                aria-disabled={card.approve.inert || undefined}
                aria-describedby={whyId}
                // A key that is held down clicks again and again.
                onKeyDown={(event) => event.repeat && event.preventDefault()}
                onClick={() => forms.approve(key)}
              >
                <Named label={FORM_WORDS.approve} name={isAlone ? null : what} />
              </button>
              <button
                type="button"
                className="btn btn--secondary"
                aria-disabled={card.preview.inert || undefined}
                aria-describedby={card.preview.inert ? whyId : undefined}
                onClick={() => forms.preview(key)}
              >
                <Named label={FORM_WORDS.preview} name={isAlone ? null : what} />
              </button>
            </>
          )}
          {card?.copy && (
            <button
              type="button"
              className="link link-button"
              aria-disabled={card.copy.inert || undefined}
              onClick={() => forms.copy(key)}
            >
              <Named label={FORM_WORDS.copy} name={what} />
            </button>
          )}
          {readAgain && (
            <button type="button" className="btn btn--secondary" onClick={readIt}>
              <Named label={FORM_WORDS.readAgain} name={isAlone ? null : what} />
            </button>
          )}
          {onCancel && view.cancels && (
            <button type="button" className="btn btn--secondary" onClick={onCancel}>
              {FORM_WORDS.cancel}
            </button>
          )}
          {/* The shell's status line says it to a screen reader. */}
          {(card?.previewing ?? (step === null && progress)) && (
            <span className="muted" aria-hidden="true">
              {card?.previewing ?? progress}
            </span>
          )}
        </div>
      )}
      {card && (
        <p id={whyId} className="muted-note form-card__why">
          {card.why}
        </p>
      )}
    </section>
  );
}

/** A button's or a field's label, and for a screen reader whose it is, where there are several. */
export function Named({ label, name }: { label: string; name: string | null }) {
  if (name === null) return label;
  return (
    <>
      {label} <span className="only-spoken">{name}</span>
    </>
  );
}

interface CardProps {
  view: CardView;
  name: string | null;
  places: FormPlaces;
  onType: (field: FieldView["field"], text: string) => void;
  onPaidBy: (paidBy: NonNullable<CardView["paidBy"]>["choices"][number]["value"]) => void;
  onIsPayment: (isPayment: boolean) => void;
}

function Card({ view, name, places, onType, onPaidBy, onIsPayment }: CardProps) {
  const { filesTo, facts, says, asksPayment, paidBy, fields, locked } = view;
  const paidById = useId();
  const asksId = useId();
  return (
    <>
      <p className="form-card__files">{filesTo}</p>
      <dl className="form-card__facts">
        {facts.map(({ term, text }) => (
          <div key={term}>
            <dt className="label">{term}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      {says.map((sentence) => (
        <p key={sentence}>{sentence}</p>
      ))}
      {asksPayment && (
        <div>
          <p id={asksId}>{asksPayment.says}</p>
          <label className="filing__check">
            <input
              type="checkbox"
              ref={(at) => void (places.isPayment.current = at)}
              checked={asksPayment.on}
              aria-disabled={locked || undefined}
              aria-describedby={asksId}
              onChange={(event) => onIsPayment(event.target.checked)}
            />
            {/* In one piece, or the box's gap would part the name from the words. */}
            <span>
              <Named label={FORM_WORDS.isPayment} name={name} />
            </span>
          </label>
        </div>
      )}
      {paidBy && (
        <div
          className="item-labels"
          role="group"
          aria-labelledby={paidById}
          tabIndex={-1}
          ref={(at) => void (places.paidBy.current = at)}
        >
          <span id={paidById} className="label">
            <Named label={FORM_WORDS.paidBy} name={name} />
          </span>
          {paidBy.choices.map(({ value, label, on }) => (
            <button
              key={value}
              type="button"
              className="choice"
              aria-pressed={on}
              aria-disabled={locked || undefined}
              onClick={() => onPaidBy(value)}
            >
              {label}
            </button>
          ))}
          {paidBy.refusal && <Refusal words={paidBy.refusal} />}
        </div>
      )}
      <div className="form-card__fields">
        {fields.map((field) => (
          <Field
            key={field.field}
            field={field}
            name={name}
            locked={locked}
            at={places[field.field]}
            onType={(text) => onType(field.field, text)}
          />
        ))}
      </div>
    </>
  );
}

interface FieldProps {
  field: FieldView;
  name: string | null;
  locked: boolean;
  at: RefObject<HTMLElement | null>;
  onType: (text: string) => void;
}

function Field({ field: { label, hint, value, refusal }, name, locked, at, onType }: FieldProps) {
  const id = useId();
  return (
    <div className="combo">
      <label htmlFor={id} className="label">
        <Named label={label} name={name} />
      </label>
      <input
        id={id}
        ref={(input) => void (at.current = input)}
        type="text"
        className="input"
        autoComplete="off"
        placeholder={hint}
        value={value}
        readOnly={locked}
        aria-invalid={refusal !== null || undefined}
        aria-describedby={refusal === null ? undefined : `${id}-why`}
        onChange={(event) => onType(event.target.value)}
      />
      <div id={`${id}-why`}>{refusal && <Refusal words={refusal} />}</div>
    </div>
  );
}

export function TypedWords({ typed }: { typed: { term: string; text: string }[] }) {
  if (typed.length === 0) return null;
  return (
    <div>
      <p className="label">{FORM_WORDS.typed}</p>
      <Notes notes={typed.map(({ term, text }) => `${term}: ${text}`)} />
    </div>
  );
}

type FormPlaces = Record<FormField, RefObject<HTMLElement | null>> & {
  card: RefObject<HTMLElement | null>;
  title: RefObject<HTMLHeadingElement | null>;
  end: RefObject<HTMLParagraphElement | null>;
  step: RefObject<HTMLHeadingElement | null>;
  undo: RefObject<HTMLButtonElement | null>;
};

/**
 * Moves the focus to the card once it is there, a field that is refused, what came of a click, the open undo or its button,
 * when form-view.ts says so. Not from a field, where the admin may be typing by then, nor from elsewhere on the page.
 */
function useFormFocus({ focus, ended }: FormView): FormPlaces {
  const places: FormPlaces = {
    card: useRef<HTMLElement>(null),
    title: useRef<HTMLHeadingElement>(null),
    items: useRef<HTMLElement>(null),
    purpose: useRef<HTMLElement>(null),
    attendees: useRef<HTMLElement>(null),
    paidBy: useRef<HTMLElement>(null),
    isPayment: useRef<HTMLElement>(null),
    step: useRef<HTMLHeadingElement>(null),
    undo: useRef<HTMLButtonElement>(null),
    end: useEndFocus(ended),
  };
  const at = useRef(places);
  const n = focus?.n;
  const to = focus?.at;
  const moved = useRef(n ?? 0);
  useEffect(() => {
    if (n === undefined || to === undefined || n <= moved.current) return;
    moved.current = n;
    const { activeElement } = document;
    const { card } = at.current;
    const isHere = card.current?.closest("[data-forms]")?.contains(activeElement) ?? false;
    if (activeElement instanceof HTMLInputElement || !(isHere || activeElement === document.body)) return;
    at.current[to].current?.focus();
  }, [n, to]);
  return places;
}

interface FormApartProps {
  form: Apart;
  forms: FormClicks;
  /** Opens the line where it is; null when the page doesn't have it. */
  onShow: (() => void) | null;
  /** The page's title, which takes the focus once this is closed. */
  title: RefObject<HTMLElement | null>;
}

/** What became of a form whose line isn't open, until Close. */
export function FormApart({ form, forms, onShow, title }: FormApartProps) {
  const { id, what, progress, alert, result, notes, lists, typed, closes, discards, ended } = form;
  const headingId = useId();
  const end = useEndFocus(ended);
  const close = () => {
    // First, since the question gives the focus back to where it was.
    title.current?.focus();
    (discards ? forms.cancel : forms.putAway)(id);
  };
  return (
    <section className="card item-apart save-apart" aria-labelledby={headingId}>
      <h2 id={headingId} className="save-apart__title">
        {what}
      </h2>
      {progress && (
        <p className="muted" aria-hidden="true">
          {progress}
        </p>
      )}
      <ClickEnd alert={alert} result={result} at={end} problemId={form.alertReport} links={forms.links} />
      <TypedWords typed={typed} />
      <Notes notes={notes} />
      <ChangeLists lists={lists} />
      {form.stoppedRun && <p className="notice">{form.stoppedRun}</p>}
      <div className="item-buttons">
        {onShow && (
          <button type="button" className="btn btn--secondary" onClick={onShow}>
            {FORM_WORDS.show}
          </button>
        )}
        {closes && (
          <button type="button" className="btn btn--secondary" onClick={close}>
            {FORM_WORDS.close}
          </button>
        )}
      </div>
    </section>
  );
}

/** Asks before what was typed goes. A modal <dialog>, so the keyboard stays in it; Escape keeps it. */
export function DiscardDialog({ question }: { question: DiscardQuestion | null }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const isOpen = question !== null;
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (isOpen && !dialog.open) dialog.showModal();
    if (!isOpen && dialog.open) dialog.close();
  }, [isOpen]);
  return (
    <dialog
      ref={ref}
      className="modal amazon-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        question?.answer(false);
      }}
    >
      {question && (
        <>
          <h2 id={titleId} className="card-title">
            {question.title}
          </h2>
          <p>{question.says}</p>
          <div className="run-actions amazon-dialog__actions">
            <button type="button" className="btn btn--primary" onClick={() => question.answer(false)}>
              {FORM_WORDS.keep}
            </button>
            <button type="button" className="btn btn--secondary" onClick={() => question.answer(true)}>
              {FORM_WORDS.discard}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
