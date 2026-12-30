// Drive's query language, the part the code uses, read and evaluated over the fake's files rather than matched as the
// strings drive.ts builds: so a query drive.ts builds wrong finds the wrong files here too. The clauses:
//
//   '<id>' in parents          name = '<n>'            name contains '<word start>'
//   'root' in parents (in a My Drive: the account's My Drive root)
//   mimeType = '<t>'           mimeType != '<t>'       trashed = false
//   appProperties has { key='<k>' and value='<v>' }
//
// joined by `and`. A value is a single-quoted string with \' and \\ escapes, as escapeQueryValue writes them. Any
// other clause, operator or joiner is refused, naming where it starts. Synthetic data only.

import type { DriveFile } from "../../src/shared/google/drive";
import { Unsupported } from "./http";

type Token = { kind: "string" | "word" | "symbol"; text: string; at: number };

/** One clause as a test of a file. */
type Clause = (file: DriveFile) => boolean;

export interface QueryOptions {
  /**
   * The ID Drive's `'root'` alias stands for in `'root' in parents`: the account's My Drive root, given only where the
   * model is a My Drive. Without it, 'root' is an ID like any other, which no file has as its parent.
   */
  root?: string;
}

/** The files that match the query, in the order given. An empty query matches every file. */
export function filterByQuery(files: readonly DriveFile[], q: string, opts: QueryOptions = {}): DriveFile[] {
  const clauses = parseQuery(q, opts);
  return files.filter((file) => clauses.every((clause) => clause(file)));
}

/** The clauses of a query; throws Unsupported naming the first part it can't read. */
export function parseQuery(q: string, opts: QueryOptions = {}): Clause[] {
  const tokens = tokenize(q);
  const clauses: Clause[] = [];
  let i = 0;
  const unsupported = (at: number): Unsupported =>
    new Unsupported(`the Drive query clause starting at "${q.slice(at).trim()}"`);
  const take = (kind: Token["kind"], text?: string): Token | null => {
    const t = tokens[i];
    if (t === undefined || t.kind !== kind || (text !== undefined && t.text !== text)) return null;
    i++;
    return t;
  };
  while (i < tokens.length) {
    const start = tokens[i]!.at;
    const clause = readClause();
    if (clause === null) throw unsupported(start);
    clauses.push(clause);
    if (i < tokens.length && take("word", "and") === null) throw unsupported(tokens[i]!.at);
  }
  return clauses;

  function readClause(): Clause | null {
    const parentId = take("string");
    if (parentId !== null) {
      const id = parentId.text === "root" && opts.root !== undefined ? opts.root : parentId.text;
      return take("word", "in") && take("word", "parents") ? (f) => (f.parents ?? []).includes(id) : null;
    }
    const field = take("word");
    if (field === null) return null;
    if (field.text === "name") {
      if (take("symbol", "=")) {
        const v = take("string");
        return v && ((f) => f.name === v.text);
      }
      if (take("word", "contains")) {
        const v = take("string");
        return v && ((f) => nameContains(f.name, v.text));
      }
      return null;
    }
    if (field.text === "mimeType") {
      const op = take("symbol", "=") ?? take("symbol", "!=");
      const v = op && take("string");
      if (!op || !v) return null;
      return op.text === "=" ? (f) => f.mimeType === v.text : (f) => f.mimeType !== v.text;
    }
    if (field.text === "trashed") {
      return take("symbol", "=") && take("word", "false") ? (f) => !f.trashed : null;
    }
    if (field.text === "appProperties") {
      if (!take("word", "has") || !take("symbol", "{")) return null;
      const key = take("word", "key") && take("symbol", "=") && take("string");
      const value = key && take("word", "and") && take("word", "value") && take("symbol", "=") && take("string");
      if (!key || !value || !take("symbol", "}")) return null;
      return (f) => f.appProperties[key.text] === value.text;
    }
    return null;
  }
}

/**
 * Drive's `name contains`: the value matches the start of the name or of a word in it, case aside ("Hello" finds
 * HelloWorld and "Hello world"; "World" finds only the second).
 */
function nameContains(name: string, value: string): boolean {
  const v = value.toLowerCase();
  const n = name.toLowerCase();
  return n.startsWith(v) || n.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(v));
}

function tokenize(q: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < q.length) {
    const ch = q[i]!;
    if (/\s/.test(ch)) {
      i++;
    } else if (ch === "'") {
      const at = i;
      let text = "";
      i++;
      for (;;) {
        if (i >= q.length) throw new Unsupported(`the Drive query "${q}": a string with no closing quote`);
        const c = q[i]!;
        if (c === "\\") {
          text += q[i + 1] ?? "";
          i += 2;
        } else if (c === "'") {
          i++;
          break;
        } else {
          text += c;
          i++;
        }
      }
      tokens.push({ kind: "string", text, at });
    } else if (q.startsWith("!=", i)) {
      tokens.push({ kind: "symbol", text: "!=", at: i });
      i += 2;
    } else if ("={}".includes(ch)) {
      tokens.push({ kind: "symbol", text: ch, at: i });
      i++;
    } else {
      const word = /^[A-Za-z]+/.exec(q.slice(i))?.[0];
      // Anything else (a comparison, a date, a bracket) is a clause the stand-in can't read: it names it from here.
      tokens.push({ kind: "word", text: word ?? q.slice(i), at: i });
      i += word?.length ?? q.length;
    }
  }
  return tokens;
}
