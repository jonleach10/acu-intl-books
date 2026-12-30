// The program's legal name. Every record and form names it as the one who made it, so without it none is made. The command
// line has it from config.json, the app from Settings; before those are read, it is empty.

import { PlainError } from "./plain-error";

/** For a tool that prints the name or fills it in: called before anything is read or written, dry runs included. */
export function checkLegalName(config: { legalName?: string }): void {
  if (isGivenName(config.legalName)) return;
  throw new PlainError(
    'No "legalName" in config.json. Add the program\'s legal name, such as "legalName": "Example Program GmbH", then run again. Nothing was written.',
  );
}

/** The name a document gives as its maker. Throws while there is none, so no document can go out without it. */
export function makersLegalName(program: { legalName: string }): string {
  if (isGivenName(program.legalName)) return program.legalName;
  throw new PlainError("The program has no legal name yet, so no record or form can be made.");
}

/** Whether the program has one: false in the installed app until its Settings are read. */
export function hasLegalName(program: { legalName: string }): boolean {
  return isGivenName(program.legalName);
}

/** config.example.json's own value starts with PASTE_, as its spreadsheet ID does: left as it is, it's no name. */
export function isGivenName(name: string | null | undefined): name is string {
  return typeof name === "string" && name.trim() !== "" && !name.startsWith("PASTE_");
}
