// An opened bank line's Category and Tag: the field to choose one in, the tags, what the vendor rules give, and Save. And
// what became of a save whose line isn't open. It draws what line-form.ts says and decides nothing itself.

import { type RefObject, useEffect, useId, useRef } from "react";
import { ChoiceField, Notes } from "./ChoiceField";
import { ClickEnd, useEndFocus } from "./ClickEnd";
import { LINE_WORDS, type LineApart, type LineFormView } from "./line-form";
import { leadOn } from "./offer-view";
import { RuleOffer } from "./RuleOffer";
import { ReportButton } from "./StuckPanel";
import { ChangeLists } from "./Undo";
import { UndoStep } from "./UndoStep";
import type { LineClicks } from "./useLineForm";

interface LineFormProps {
  /** The bank line's key. */
  line: string;
  name: string;
  lines: LineClicks;
  /** Another form on the line has the primary button. */
  isQuiet?: boolean;
}

export function LineForm({ line, name, lines, isQuiet = false }: LineFormProps) {
  const view = lines.form(line);
  const { read, readBeside, months } = lines;
  useEffect(() => read(line), [read, line]);
  const beside = useRef(months);
  useEffect(() => {
    if (beside.current === months) return;
    beside.current = months;
    readBeside(line);
  }, [months, readBeside, line]);

  const { reading, problem, holds, category, tags, rules, missing, save, undo, step, cancels, locked } = view;
  const { alert, result, lists } = view;
  const places = useFormFocus(view);
  const tagId = useId();
  const whyId = useId();
  const describedBy = save?.why ? whyId : undefined;
  const offer = lines.offers.view(line);
  const lead = leadOn(offer, isQuiet);
  return (
    <div className="line-form__and-offer">
      <form
        className="line-form"
        aria-label={`${LINE_WORDS.form}, ${name}`}
        tabIndex={-1}
        ref={places.form}
        onSubmit={(event) => {
          event.preventDefault();
          lines.save(line);
        }}
      >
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
              onClick={() => {
                read(line);
                // The button goes while the line is read, and the field takes the focus from here once it is there.
                places.form.current?.focus();
              }}
            >
              {LINE_WORDS.tryAgain}
            </button>
            <ReportButton problemId={view.problemReport} links={lines.links} />
          </div>
        )}
        {holds && (
          <p>
            <span className="label">{LINE_WORDS.category}</span> {holds}
          </p>
        )}
        {category && (
          <div className="line-form__fields">
            <ChoiceField
              label={LINE_WORDS.category}
              view={category}
              locked={locked}
              onAct={(does) => lines.field(line, does)}
              at={places.field}
              notes={[category.now, category.says]}
            />
            {tags && (
              <div className="item-labels line-form__tags" role="group" aria-labelledby={tagId}>
                <span id={tagId} className="label">
                  {LINE_WORDS.tag}
                </span>
                {tags.choices.map(({ tag, on }) => (
                  <button
                    key={tag}
                    type="button"
                    className="choice line-form__tag"
                    aria-pressed={on}
                    aria-disabled={locked || undefined}
                    onClick={() => lines.tag(line, tag)}
                  >
                    {tag}
                  </button>
                ))}
                <Notes notes={[tags.now, tags.says]} />
              </div>
            )}
          </div>
        )}
        {rules && (
          <div className="line-form__rules">
            <p>{rules.says}</p>
            {rules.press && (
              <button
                type="button"
                className={rules.press.saves ? "btn btn--secondary" : "link link-button"}
                aria-disabled={rules.press.inert || undefined}
                aria-describedby={rules.press.inert ? describedBy : undefined}
                onClick={() => lines.useRules(line, rules.press!)}
              >
                {rules.press.label}
              </button>
            )}
          </div>
        )}
        <Notes notes={[missing]} />
        {save && (
          <div className="item-buttons">
            <button
              type="submit"
              className={lead === "form" ? "btn btn--primary" : "btn btn--secondary"}
              aria-disabled={save.inert || undefined}
              aria-describedby={describedBy}
              ref={places.save}
            >
              {save.label}
            </button>
            {cancels && (
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => {
                  lines.cancel(line);
                  // The button goes with what it put back.
                  places.field.current?.focus();
                }}
              >
                {LINE_WORDS.cancel}
              </button>
            )}
            {/* The shell's status line says it to a screen reader. */}
            {view.progress && (
              <span className="muted" aria-hidden="true">
                {view.progress}
              </span>
            )}
            {save.why && (
              <span id={whyId} className="muted-note">
                {save.why}
              </span>
            )}
          </div>
        )}
        {/* Under the button that was pressed, so that nothing above it moves. */}
        {step && (
          <UndoStep
            step={step}
            isQuiet={isQuiet}
            title={places.step}
            onUndo={() => lines.undo(line)}
            onCancel={() => lines.cancelUndo(line)}
          />
        )}
        <div className="line-form__end">
          <ClickEnd alert={alert} result={result} at={places.end} problemId={view.alertReport} links={lines.links} />
          {undo && (
            <button
              type="button"
              className="btn btn--secondary"
              aria-disabled={undo.inert || undefined}
              aria-describedby={undo.inert ? describedBy : undefined}
              ref={places.undo}
              onClick={() => lines.undo(line)}
            >
              {LINE_WORDS.undo}
            </button>
          )}
        </div>
        <ChangeLists lists={lists} />
      </form>
      {/* A form of its own, so that Enter in one never saves the other. */}
      <RuleOffer
        line={line}
        view={offer}
        offers={lines.offers}
        links={lines.links}
        isQuiet={lead === "other"}
        save={places.save}
      />
    </div>
  );
}

interface FormPlaces {
  form: RefObject<HTMLFormElement | null>;
  end: RefObject<HTMLParagraphElement | null>;
  field: RefObject<HTMLInputElement | null>;
  save: RefObject<HTMLButtonElement | null>;
  step: RefObject<HTMLHeadingElement | null>;
  undo: RefObject<HTMLButtonElement | null>;
}

/**
 * Moves the focus into the field of a line that was opened for its Category, once and only while it is still where the
 * line was opened, and from the form, where Try Again leaves it; to Save, the open undo or its button, when line-form.ts
 * says so; and to what came of a save.
 */
function useFormFocus({ startsInField, category, focus, ended }: LineFormView): FormPlaces {
  const places: FormPlaces = {
    form: useRef<HTMLFormElement>(null),
    field: useRef<HTMLInputElement>(null),
    save: useRef<HTMLButtonElement>(null),
    step: useRef<HTMLHeadingElement>(null),
    undo: useRef<HTMLButtonElement>(null),
    end: useEndFocus(ended),
  };
  const at = useRef(places);
  const { form, field } = places;
  const hasField = category !== null;
  useEffect(() => {
    if (hasField && document.activeElement === form.current) field.current?.focus();
  }, [hasField, form, field]);
  const started = useRef(false);
  useEffect(() => {
    if (!startsInField || started.current) return;
    started.current = true;
    const { activeElement } = document;
    const row = form.current?.closest("tr")?.previousElementSibling;
    if (activeElement === document.body || row?.contains(activeElement)) field.current?.focus();
  }, [startsInField, form, field]);
  const n = focus?.n;
  const to = focus?.at;
  const moved = useRef(n);
  useEffect(() => {
    if (n === undefined || to === undefined || n === moved.current) return;
    moved.current = n;
    at.current[to].current?.focus();
  }, [n, to]);
  return places;
}

interface SaveApartProps {
  save: LineApart;
  lines: Pick<LineClicks, "putAway">;
  links: LineClicks["links"];
  /** Opens the line where it is; null when the page doesn't have it. */
  onShow: (() => void) | null;
  /** The page's title, which takes the focus once this is closed. */
  title: RefObject<HTMLElement | null>;
}

/** What became of a save, or of a rule offer, whose line isn't open, until Close. */
export function SaveApart({ save, lines, links, onShow, title }: SaveApartProps) {
  const headingId = useId();
  const { id, what, progress, alert, result, lists, ended } = save;
  const end = useEndFocus(ended);
  const close = () => {
    lines.putAway(id);
    title.current?.focus();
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
      <ClickEnd alert={alert} result={result} at={end} problemId={save.alertReport} links={links} />
      <ChangeLists lists={lists} />
      <div className="item-buttons">
        {onShow && (
          <button type="button" className="btn btn--secondary" onClick={onShow}>
            {LINE_WORDS.show}
          </button>
        )}
        {progress === null && (
          <button type="button" className="btn btn--secondary" onClick={close}>
            {LINE_WORDS.close}
          </button>
        )}
      </div>
    </section>
  );
}
