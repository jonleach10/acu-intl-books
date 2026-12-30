// The vendor rule that a bank line's save may be worth, under the line's form: what the rule would give, the bank lines it
// covers and three choices, then what became of the one that was pressed, with its undo. It draws what offer-view.ts says
// and decides nothing itself.

import { type RefObject, useEffect, useId, useRef } from "react";
import { Refusal } from "./ChoiceField";
import { ClickEnd, useEndFocus } from "./ClickEnd";
import { MATCH_FOLD, OFFER_WORDS, type OfferFocus, type OfferView, type QuestionView } from "./offer-view";
import { ReportButton, type StuckPanelLinks } from "./StuckPanel";
import { ChangeLists } from "./Undo";
import { UndoStep } from "./UndoStep";
import type { OfferClicks } from "./useOffer";

interface RuleOfferProps {
  /** The bank line's key. */
  line: string;
  view: OfferView;
  offers: OfferClicks;
  /** Something else on the line has the primary button. */
  isQuiet: boolean;
  /** For each way to Report a Problem. */
  links: StuckPanelLinks;
  /** The form's Save, which takes the focus once the question is gone. */
  save: RefObject<HTMLButtonElement | null>;
}

export function RuleOffer({ line, view, offers, links, isQuiet, save }: RuleOfferProps) {
  const { question, quiet, progress, alert, result, lists, finish, undo, step, why } = view;
  const places = useOfferFocus(view, save);
  const whyId = useId();
  const describedBy = why ? whyId : undefined;

  // The lines are counted again by themselves, once the admin stops typing.
  const { look } = offers;
  const asks = offers.looks(line);
  const path = asks?.path;
  const of = asks?.of;
  const afterMs = asks?.afterMs;
  useEffect(() => {
    if (path === undefined || of === undefined) return;
    const timer = setTimeout(() => look(line, path, of), afterMs);
    return () => clearTimeout(timer);
  }, [line, path, of, afterMs, look]);

  return (
    <div className="rule-offer">
      {quiet && (
        <div className="rule-offer__quiet muted-note">
          <p>{quiet.says.join(" ")}</p>
          <ReportButton problemId={quiet.problemId} links={links} />
          {quiet.shows && (
            <button type="button" className="link link-button" onClick={() => offers.show(line)}>
              {OFFER_WORDS.show}
            </button>
          )}
        </div>
      )}
      <div className="line-form__end">
        <ClickEnd alert={alert} result={result} at={places.end} problemId={view.alertReport} links={links} />
        {(finish || undo) && (
          <div className="item-buttons">
            {finish && (
              <button
                type="button"
                className={isQuiet ? "btn btn--secondary" : "btn btn--primary"}
                aria-disabled={finish.inert || undefined}
                aria-describedby={describedBy}
                onClick={() => offers.take(line)}
              >
                {OFFER_WORDS.tryAgain}
              </button>
            )}
            {undo && (
              <button
                type="button"
                className="btn btn--secondary"
                aria-disabled={undo.inert || undefined}
                aria-describedby={describedBy}
                ref={places.undo}
                onClick={() => offers.undo(line)}
              >
                {OFFER_WORDS.undo}
              </button>
            )}
          </div>
        )}
      </div>
      {why && (
        <p id={whyId} className="muted-note">
          {why}
        </p>
      )}
      <ChangeLists lists={lists} />
      {step && (
        <UndoStep
          step={step}
          isQuiet={isQuiet}
          title={places.step}
          onUndo={() => offers.undo(line)}
          onCancel={() => offers.cancelUndo(line)}
        />
      )}
      {question ? (
        <Question {...{ line, question, progress, offers, isQuiet }} title={places.title} />
      ) : (
        step === null && <Progress words={progress} />
      )}
    </div>
  );
}

/** By the button that was pressed. The shell's status line says it to a screen reader. */
function Progress({ words }: { words: string | null }) {
  if (words === null) return null;
  return (
    <p className="muted" aria-hidden="true">
      {words}
    </p>
  );
}

interface QuestionProps extends Pick<RuleOfferProps, "line" | "offers" | "isQuiet"> {
  question: QuestionView;
  progress: string | null;
  title: RefObject<HTMLHeadingElement | null>;
}

function Question({ line, question, progress, offers, isQuiet, title: titleRef }: QuestionProps) {
  const { title, says, fields, sides, gives, count, failure, isOld, groups, match } = question;
  const { take, skip, stop, again, why, locked } = question;
  const titleId = useId();
  const sideId = useId();
  const countId = useId();
  const whyId = useId();
  const describedBy = why ? `${countId} ${whyId}` : countId;
  return (
    <form
      className="rule-offer__question"
      aria-labelledby={titleId}
      onSubmit={(event) => {
        event.preventDefault();
        offers.take(line);
      }}
    >
      <h3 id={titleId} className="rule-form__title" tabIndex={-1} ref={titleRef}>
        {title}
      </h3>
      {says.map((sentence) => (
        <p key={sentence}>{sentence}</p>
      ))}
      {fields.length > 0 && (
        <div className="rule-form__fields">
          {fields.map(({ field, label, text, refusal }) => (
            <TextField
              key={field}
              label={label}
              text={text}
              refusal={refusal}
              locked={locked}
              onType={(typed) => offers.type(line, field, typed)}
            />
          ))}
        </div>
      )}
      {sides.length > 0 && (
        <div className="item-labels" role="group" aria-labelledby={sideId}>
          <span id={sideId} className="label">
            {OFFER_WORDS.side}
          </span>
          {sides.map(({ side, label, on }) => (
            <button
              key={side}
              type="button"
              className="choice"
              aria-pressed={on}
              aria-disabled={locked || undefined}
              onClick={() => offers.side(line, side)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {gives && <p>{gives}</p>}
      {/* Always there, so a screen reader says each new count. */}
      <p id={countId} className="rule-form__effect" role="status">
        {count}
      </p>
      {failure && (
        <div>
          <p className="notice" role="alert">
            {failure}
          </p>
          <button type="button" className="btn btn--secondary item-again" onClick={() => offers.lookAgain(line)}>
            {OFFER_WORDS.tryAgain}
          </button>
        </div>
      )}
      {/* Above the lines: the count is what the admin decides by, and the lines can be many. */}
      <div className="item-buttons">
        {take && (
          <button
            type="submit"
            className={isQuiet ? "btn btn--secondary" : "btn btn--primary"}
            aria-disabled={take.inert || undefined}
            aria-describedby={describedBy}
          >
            {take.label}
          </button>
        )}
        {again && (
          <button
            type="button"
            className={again.leads && !isQuiet ? "btn btn--primary" : "btn btn--secondary"}
            aria-disabled={again.inert || undefined}
            aria-describedby={describedBy}
            onClick={() => offers.readAgain(line)}
          >
            {OFFER_WORDS.readAgain}
          </button>
        )}
        <button
          type="button"
          className="btn btn--secondary"
          aria-disabled={skip.inert || undefined}
          onClick={() => offers.skip(line)}
        >
          {OFFER_WORDS.skip}
        </button>
        {stop && (
          <button
            type="button"
            className="link link-button"
            aria-disabled={stop.inert || undefined}
            aria-describedby={describedBy}
            onClick={() => offers.stop(line)}
          >
            {OFFER_WORDS.stop}
          </button>
        )}
      </div>
      <Progress words={progress} />
      {why && (
        <p id={whyId} className="muted-note">
          {why}
        </p>
      )}
      {(groups.length > 0 || match) && (
        <div className={isOld ? "rule-offer__lines rule-offer__lines--old" : "rule-offer__lines"} aria-busy={isOld}>
          {groups.map(({ heading, lines, all }) => (
            <div key={heading}>
              <ChangeLists lists={[{ heading, lines }]} />
              {all && (
                <button
                  type="button"
                  className="link link-button rule-offer__all"
                  aria-expanded={all.open}
                  aria-label={all.name}
                  onClick={() => offers.fold(line, heading)}
                >
                  {all.label}
                </button>
              )}
            </div>
          ))}
          {match && (
            <div>
              <button
                type="button"
                className="link link-button fold-button"
                aria-expanded={match.open}
                onClick={() => offers.fold(line, MATCH_FOLD)}
              >
                {match.label}
              </button>
              {match.list && <ChangeLists lists={[match.list]} />}
            </div>
          )}
        </div>
      )}
    </form>
  );
}

interface TextFieldProps {
  label: string;
  text: string;
  refusal: string | null;
  locked: boolean;
  onType: (text: string) => void;
}

function TextField({ label, text, refusal, locked, onType }: TextFieldProps) {
  const id = useId();
  return (
    <div className="combo">
      <label htmlFor={id} className="label">
        {label}
      </label>
      <input
        id={id}
        type="text"
        className="input rule-form__text"
        autoComplete="off"
        spellCheck={false}
        value={text}
        readOnly={locked}
        aria-describedby={`${id}-now`}
        aria-invalid={refusal !== null || undefined}
        onChange={(event) => onType(event.target.value)}
      />
      <div id={`${id}-now`}>{refusal && <Refusal words={refusal} />}</div>
    </div>
  );
}

interface OfferPlaces {
  end: RefObject<HTMLParagraphElement | null>;
  title: RefObject<HTMLHeadingElement | null>;
  step: RefObject<HTMLHeadingElement | null>;
  undo: RefObject<HTMLButtonElement | null>;
  save: RefObject<HTMLButtonElement | null>;
}

/** Moves the focus where offer-view.ts says, once each time, and to what came of a press whose button is gone. */
function useOfferFocus({ focus, ended }: OfferView, save: RuleOfferProps["save"]): OfferPlaces {
  const places: OfferPlaces & Record<OfferFocus, RefObject<HTMLElement | null>> = {
    end: useEndFocus(ended),
    title: useRef<HTMLHeadingElement>(null),
    step: useRef<HTMLHeadingElement>(null),
    undo: useRef<HTMLButtonElement>(null),
    save,
  };
  const at = useRef(places);
  const n = focus?.n;
  const to = focus?.at;
  const ifLost = focus?.ifLost;
  const moved = useRef(n);
  useEffect(() => {
    if (n === undefined || to === undefined || n === moved.current) return;
    moved.current = n;
    if (!ifLost || document.activeElement === document.body) at.current[to].current?.focus();
  }, [n, to, ifLost]);
  return places;
}
