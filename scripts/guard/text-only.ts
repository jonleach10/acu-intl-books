// A Bash command that only searches or edits text, and holds words an "ask" rule stops for, such as the flag that runs a
// tool on production. The rule can't tell the two apart, so the command waits for support's yes, for hours when support
// is away. Such a command is refused at once instead, with another way to do it. This only ever refuses, so nothing gets
// past the rule here: a command that names another program, or may start one, is left to the rule, which asks.

import { lex } from "./gh";

/** Programs that read or write text and start no other program, but for the flags below. `cd` only says where. */
const TEXT_PROGRAMS = new Set([
  ...["grep", "egrep", "fgrep", "rg", "sed", "jq", "cat", "head", "tail", "wc", "sort", "uniq", "cut", "tr"],
  ...["diff", "echo", "printf", "ls", "find", "cd", "true"],
]);
/** Git's commands that read history or take a message. */
const TEXT_GIT = new Set(["grep", "log", "show", "diff", "blame", "status", "commit"]);
/** Flags that make one of these start a program, or run one on each file. */
const STARTS_A_PROGRAM = /^(?:-O|--open-files-in-pager|--pre|--compress-program|--ext-diff|--textconv|-exec|-ok)/;
/** `NAME=value` before the program. */
const SETTING = /^[A-Za-z_]\w*=/;

/** The words of each rule that asks about any command holding them: `Bash(*words*)`. */
export function askedWords(settings: string): string[] {
  const { permissions } = JSON.parse(settings) as { permissions?: { ask?: string[] } };
  return (permissions?.ask ?? []).flatMap((rule) => {
    const words = /^Bash\(\*([^*]+)\*\)$/.exec(rule)?.[1];
    return words === undefined ? [] : [words];
  });
}

/** True when these words of one simple command run a text program and nothing else. */
function onlyText(words: readonly string[]): boolean {
  const [first, ...args] = words.slice(words.findIndex((word) => !SETTING.test(word)));
  if (first === undefined || args.some((arg) => STARTS_A_PROGRAM.test(arg))) return false;
  const program = first.split("/").pop()!;
  if (program !== "git") return TEXT_PROGRAMS.has(program);
  // Any other setting before git's command, such as -c, can name a program to run.
  return TEXT_GIT.has((args[0] === "-C" ? args[2] : args[0]) ?? "");
}

/** Why to refuse the command, or null to leave it to the rules. */
export function textOnlyRefusal(command: string, asked: readonly string[]): string | null {
  const words = asked.find((text) => command.includes(text));
  if (words === undefined) return null;
  let segments;
  try {
    // Where output goes says nothing about what runs, and lex would split at the & of 2>&1.
    segments = lex(command.replaceAll(/\d*>&\d|&>/g, ">"));
  } catch {
    return null;
  }
  // A substitution runs a command of its own, inside quotes too. lex doesn't look for one inside ${…} or $'…'.
  const hidesACommand = segments.flat().some((word) => word.subs.length > 0 || /\$[{']/.test(word.text));
  if (segments.length === 0 || hidesACommand) return null;
  if (!segments.every((segment) => onlyText(segment.map((word) => word.text)))) return null;
  return [
    `This command only searches or edits text, but it holds "${words}", which the rules ask support about, so it would`,
    "wait for an answer. Use the Read tool to read the file, the Edit tool to change it, and git commit -F with a file",
    "for a message. To search many files, search for the plain word, such as production.",
    "This is about text only. A command that runs a tool with those words goes to support: never reword one.",
  ].join("\n");
}
