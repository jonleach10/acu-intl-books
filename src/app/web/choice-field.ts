// A field that takes one of a list, by typing the start of its name or picking it: what each key and click does to it, and
// what shows. Pure. No DOM types here, so the tests run it on Node.
//
// Typing never guesses: the field holds what it held until the text is one of the list, or empty. The first name that
// starts with the text is ready to be taken with Enter or Tab.

export interface FieldOption {
  value: string;
  /** Its name, which typing finds it by. */
  label: string;
}

/** What the admin is doing in it. */
export interface FieldState {
  /** What is typed and not taken yet; null while the field shows what it holds. */
  typed: string | null;
  /** Null while the list is closed. `active`: the option that Enter takes. */
  list: { active: string | null } | null;
}

export interface Field extends FieldState {
  value: string;
}

export const fieldAtRest: FieldState = { typed: null, list: null };

export type FieldAction =
  | { do: "type"; text: string }
  | { do: "open" }
  | { do: "move"; by: 1 | -1 }
  | { do: "pick"; value: string }
  /** Back to what the field holds. */
  | { do: "put-back" }
  /** The focus went elsewhere. */
  | { do: "leave" };

const plain = (text: string): string => text.trim().toLowerCase();

/** The options whose name starts with what is typed; all of them while nothing is. */
function fitting({ typed }: FieldState, options: readonly FieldOption[]): readonly FieldOption[] {
  return typed === null ? options : options.filter((o) => plain(o.label).startsWith(plain(typed)));
}

/** The value the field stands for now: "" for an empty one, and null while the text is none of the list. */
export function decided(field: Field, options: readonly FieldOption[]): string | null {
  const { typed, value } = field;
  if (typed === null) return value;
  if (plain(typed) === "") return "";
  return options.find((o) => plain(o.label) === plain(typed))?.value ?? null;
}

export function fieldReducer(field: Field, options: readonly FieldOption[], action: FieldAction): Field {
  switch (action.do) {
    case "type": {
      const typed = { ...field, typed: action.text };
      const first = plain(action.text) === "" ? undefined : fitting(typed, options)[0];
      return { ...typed, list: { active: first?.value ?? null } };
    }
    case "open":
      return field.list === null ? opened(field, options) : field;
    case "move": {
      const from = field.list === null ? opened(field, options) : field;
      const fits = fitting(field, options);
      if (fits.length === 0) return from;
      const at = fits.findIndex((o) => o.value === from.list!.active);
      // Opening it stops at what the field holds, when that is on the list.
      if (field.list === null && at !== -1) return from;
      const next = at === -1 ? (action.by === 1 ? 0 : fits.length - 1) : (at + action.by + fits.length) % fits.length;
      return { ...from, list: { active: fits[next]!.value } };
    }
    case "pick":
      return { value: action.value, ...fieldAtRest };
    case "put-back":
      return { ...field, ...fieldAtRest };
    case "leave": {
      const value = decided(field, options);
      return value === null ? { ...field, list: null } : { value, ...fieldAtRest };
    }
  }
}

function opened(field: Field, options: readonly FieldOption[]): Field & { list: NonNullable<Field["list"]> } {
  const held = fitting(field, options).find((o) => o.value === field.value);
  return { ...field, list: { active: held?.value ?? null } };
}

/** What a key does in the field, by its DOM name; null for one that does what it does in any other field. */
export function keyDoes(field: Field, options: readonly FieldOption[], key: string): FieldAction | null {
  const { list, typed } = field;
  const active = list?.active ?? null;
  switch (key) {
    case "ArrowDown":
      return { do: "move", by: 1 };
    case "ArrowUp":
      return { do: "move", by: -1 };
    case "Tab":
      return active === null ? null : { do: "pick", value: active };
    case "Enter":
      if (active !== null) return { do: "pick", value: active };
      return list !== null && decided(field, options) !== null ? { do: "leave" } : null;
    case "Escape":
      return list !== null || typed !== null ? { do: "put-back" } : null;
    default:
      return null;
  }
}

export interface FieldView {
  text: string;
  /** The list, while it is open and has any. */
  options: (FieldOption & { active: boolean; on: boolean })[];
  /** The text is the start of none. */
  fitsNone: boolean;
}

export function fieldView(field: Field, options: readonly FieldOption[]): FieldView {
  const { typed, list, value } = field;
  const fits = fitting(field, options);
  return {
    text: typed ?? value,
    options:
      list === null ? [] : fits.map((o) => ({ ...o, active: o.value === list.active, on: o.value === field.value })),
    fitsNone: fits.length === 0,
  };
}

/** The field as ChoiceField.tsx draws it. */
export interface ChoiceFieldView extends FieldView {
  /** The text is the start of none on the list. */
  none: string | null;
  /** What a key does, by its DOM name; null for one that isn't the field's own. */
  keys: (key: string) => FieldAction | null;
}

/** `what`: what the list holds, such as "Category". */
export function choiceFieldView(field: Field, options: readonly FieldOption[], what: string): ChoiceFieldView {
  const view = fieldView(field, options);
  return {
    ...view,
    none: view.fitsNone ? `No ${what} starts with "${view.text.trim()}".` : null,
    keys: (key) => keyDoes(field, options, key),
  };
}
