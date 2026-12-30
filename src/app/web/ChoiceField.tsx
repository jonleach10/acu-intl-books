// A field that takes one of a list, such as a Category: the ARIA combo box. The focus stays in the text, and the list's
// own place in it is told by `aria-activedescendant`. What each key and click does to it is choice-field.ts's.

import { type KeyboardEvent, type Ref, useEffect, useId, useRef } from "react";
import type { ChoiceFieldView, FieldAction } from "./choice-field";

interface ChoiceFieldProps {
  label: string;
  /** What a screen reader says after it, where two fields have like labels. */
  spoken?: string | null;
  view: ChoiceFieldView;
  locked: boolean;
  onAct: (does: FieldAction) => void;
  at?: Ref<HTMLInputElement>;
  /** Why what it holds can't be saved. */
  refusal?: string | null;
  notes: (string | null)[];
}

export function ChoiceField({ label, spoken, view, locked, onAct, at, refusal = null, notes }: ChoiceFieldProps) {
  const id = useId();
  const { text, options, none, keys } = view;
  const open = options.length > 0;
  const activeAt = options.findIndex((o) => o.active);

  // A list that opens low on the page, and an option further down it, come into view.
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (open) list.current?.scrollIntoView?.({ block: "nearest" });
  }, [open]);
  useEffect(() => {
    list.current?.children[activeAt]?.scrollIntoView?.({ block: "nearest" });
  }, [activeAt]);

  const onKeyDown = (event: KeyboardEvent) => {
    const does = locked ? null : keys(event.key);
    if (does === null) return;
    // Tab takes the option and goes on to the next field.
    if (event.key !== "Tab") event.preventDefault();
    onAct(does);
  };
  return (
    <div className="combo">
      <label htmlFor={id} className="label">
        {label} {spoken && <span className="only-spoken">{spoken}</span>}
      </label>
      <div className="combo__box">
        <input
          id={id}
          ref={at}
          type="text"
          role="combobox"
          className="input combo__input"
          autoComplete="off"
          spellCheck={false}
          value={text}
          readOnly={locked}
          aria-expanded={open}
          aria-controls={open ? `${id}-list` : undefined}
          aria-autocomplete="list"
          aria-activedescendant={activeAt === -1 ? undefined : `${id}-${activeAt}`}
          aria-describedby={`${id}-now`}
          aria-invalid={refusal !== null || undefined}
          onChange={(event) => onAct({ do: "type", text: event.target.value })}
          onKeyDown={onKeyDown}
          onFocus={(event) => event.target.select()}
          onClick={() => onAct({ do: "open" })}
          onBlur={() => onAct({ do: "leave" })}
        />
        {open && (
          <ul
            id={`${id}-list`}
            ref={list}
            role="listbox"
            className="popover combo__list"
            aria-label={label}
            // The text keeps the focus, on the scrollbar and the edge too: its leaving would close the list.
            onMouseDown={(event) => event.preventDefault()}
          >
            {options.map((option, i) => (
              <li
                key={option.value}
                id={`${id}-${i}`}
                role="option"
                className={optionClass(option)}
                aria-selected={option.active}
                onClick={() => onAct({ do: "pick", value: option.value })}
              >
                {option.label}
                {option.on && <span className="only-spoken">, chosen</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      {/* Always there, so a screen reader says it once there is something to say. */}
      <p className="muted-note combo__none" role="status">
        {none}
      </p>
      <div id={`${id}-now`}>
        {refusal && <Refusal words={refusal} />}
        <Notes notes={notes} />
      </div>
    </div>
  );
}

function optionClass({ active, on }: { active: boolean; on: boolean }): string {
  return `combo__option${active ? " combo__option--active" : ""}${on ? " combo__option--on" : ""}`;
}

/** Why a field can't be saved as it is, under it. */
export function Refusal({ words }: { words: string }) {
  return (
    <p className="field-refusal" role="alert">
      {words}
    </p>
  );
}

export function Notes({ notes }: { notes: (string | null)[] }) {
  return notes.map(
    (note) =>
      note && (
        <p key={note} className="muted-note line-form__note">
          {note}
        </p>
      ),
  );
}
