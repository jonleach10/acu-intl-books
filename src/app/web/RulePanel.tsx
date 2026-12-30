// What stands under a rule: its form, or its Turn Off and Turn On, with what that would fill, then what became of the save
// and its undo. It draws what rule-form.ts says and decides nothing itself.

import { type RefCallback, useEffect, useId } from "react";
import { ChoiceField, Notes, Refusal } from "./ChoiceField";
import { ClickEnd, useEndFocus } from "./ClickEnd";
import type { FocusAt, RuleFieldView, RuleFormView, RulePanelView } from "./rule-form";
import { RULES_WORDS } from "./rules-view";
import { ReportButton } from "./StuckPanel";
import { ChangeLists } from "./Undo";
import { UndoStep } from "./UndoStep";
import type { RuleClicks } from "./useRules";

/** Keeps an element as the place the focus goes to. */
export type PlaceAt = (key: string, at: FocusAt) => RefCallback<HTMLElement>;

interface RulePanelProps {
  panel: RulePanelView;
  /** The rule's name. */
  name: string;
  rules: RuleClicks;
  placeAt: PlaceAt;
}

export function RulePanel({ panel, name, rules, placeAt }: RulePanelProps) {
  const { key, form, progress, alert, result, lists, finish, undo, step, closes, why, ended } = panel;
  const whyId = useId();
  const end = useEndFocus(ended);
  const describedBy = why ? whyId : undefined;
  return (
    <div className="rule-panel">
      {form && <RuleForm key={form.task} panelKey={key} form={form} name={name} rules={rules} placeAt={placeAt} />}
      {/* The shell's status line says it to a screen reader. */}
      {progress && step === null && (
        <p className="muted" aria-hidden="true">
          {progress}
        </p>
      )}
      <div className="line-form__end">
        <ClickEnd alert={alert} result={result} at={end} problemId={panel.problemId} links={rules.links} />
        {(finish || undo || closes) && (
          <div className="item-buttons">
            {finish && (
              <button
                type="button"
                className="btn btn--primary"
                aria-disabled={finish.inert || undefined}
                aria-describedby={describedBy}
                onClick={() => rules.save(key)}
              >
                {RULES_WORDS.tryAgain}
              </button>
            )}
            {undo && (
              <button
                type="button"
                className="btn btn--secondary"
                aria-disabled={undo.inert || undefined}
                aria-describedby={describedBy}
                ref={placeAt(key, "undo")}
                onClick={() => rules.undo(key)}
              >
                {RULES_WORDS.undo}
              </button>
            )}
            {closes && (
              <button type="button" className="btn btn--secondary" onClick={() => rules.putAway(key)}>
                {RULES_WORDS.close}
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
          title={placeAt(key, "step")}
          onUndo={() => rules.undo(key)}
          onCancel={() => rules.cancelUndo(key)}
        />
      )}
    </div>
  );
}

interface RuleFormProps extends Omit<RulePanelProps, "panel"> {
  panelKey: string;
  form: RuleFormView;
}

function RuleForm({ panelKey: key, form, name, rules, placeAt }: RuleFormProps) {
  const { title, changed, fields, says, effect, save, tryAgain, turnsOff, locked, startsIn } = form;
  const effectId = useId();
  const whyId = useId();

  // What the change would fill is asked for by itself, once the admin stops typing.
  const { look } = rules;
  const asks = rules.looks(key);
  const of = asks?.of;
  const afterMs = asks?.afterMs;
  useEffect(() => {
    if (of === undefined) return;
    const timer = setTimeout(() => look(key, of), afterMs);
    return () => clearTimeout(timer);
  }, [key, of, afterMs, look]);

  return (
    <form
      className="rule-form"
      aria-label={name === "" ? title : `${title}, ${name}`}
      onSubmit={(event) => {
        event.preventDefault();
        rules.save(key);
      }}
    >
      {/* On the screen an edited rule's own row, right above, says as much. One that is gone has none. */}
      <h3
        className={form.task === "edit" && !says ? "only-spoken" : "rule-form__title"}
        tabIndex={-1}
        ref={startsIn === null ? placeAt(key, "form") : undefined}
      >
        {title}
      </h3>
      {changed && (
        <p className="notice item-end" role="alert">
          {changed}
        </p>
      )}
      {says && <p>{says}</p>}
      {fields.length > 0 && (
        <div className="rule-form__fields" onBlur={() => rules.left(key)}>
          {fields.map((field) => (
            <Field
              key={field.column}
              panelKey={key}
              field={field}
              locked={locked}
              rules={rules}
              at={field.column === startsIn ? placeAt(key, "form") : undefined}
            />
          ))}
        </div>
      )}
      {/* Always there, so a screen reader says it each time it changes. */}
      <p id={effectId} className="rule-form__effect" role="status">
        {effect}
      </p>
      <div className="item-buttons">
        <button
          type="submit"
          className="btn btn--primary"
          aria-disabled={save.inert || undefined}
          aria-describedby={`${effectId} ${whyId}`}
        >
          {save.label}
        </button>
        {tryAgain && (
          <button type="button" className="btn btn--secondary" onClick={() => rules.lookAgain(key)}>
            {RULES_WORDS.tryAgain}
          </button>
        )}
        <ReportButton problemId={form.problemId} links={rules.links} />
        {!locked && (
          <button type="button" className="btn btn--secondary" onClick={() => rules.cancel(key)}>
            {RULES_WORDS.cancel}
          </button>
        )}
        <span id={whyId} className="muted-note rule-form__why">
          {save.why}
        </span>
        {turnsOff && (
          <button type="button" className="link link-button rule-form__off" onClick={() => rules.open(key, "turn off")}>
            {RULES_WORDS.turnOff}
          </button>
        )}
      </div>
    </form>
  );
}

interface FieldProps {
  panelKey: string;
  field: RuleFieldView;
  locked: boolean;
  rules: RuleClicks;
  at: RefCallback<HTMLElement> | undefined;
}

function Field({ panelKey: key, field, locked, rules, at }: FieldProps) {
  const id = useId();
  const { column, label, spoken, choice, text, hint, now, refusal } = field;
  if (choice) {
    return (
      <ChoiceField
        label={label}
        spoken={spoken}
        view={choice}
        locked={locked}
        onAct={(does) => rules.act(key, column, does)}
        at={at}
        refusal={refusal}
        notes={[now, hint]}
      />
    );
  }
  return (
    <div className="combo">
      <label htmlFor={id} className="label">
        {label}
      </label>
      <input
        id={id}
        ref={at}
        type="text"
        className="input rule-form__text"
        autoComplete="off"
        spellCheck={false}
        value={text}
        readOnly={locked}
        aria-describedby={`${id}-now`}
        aria-invalid={refusal !== null || undefined}
        onChange={(event) => rules.type(key, column, event.target.value)}
      />
      <div id={`${id}-now`}>
        {refusal && <Refusal words={refusal} />}
        <Notes notes={[now, hint]} />
      </div>
    </div>
  );
}
