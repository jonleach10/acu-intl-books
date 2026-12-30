// The name of a shot folder (docs/sandbox.md, Stage 2): the commit the shots show. Pure: the entry point runs the
// two git calls and passes their output here.

/** `git rev-parse --short HEAD`'s output and `git status --porcelain`'s, as the folder name: "6c68fb3" or "6c68fb3-dirty". */
export function shotStamp(head: string, porcelain: string): string {
  const hash = head.trim();
  if (!/^[0-9a-f]{7,40}$/.test(hash)) throw new Error(`git didn't give a commit hash: "${hash}"`);
  return porcelain.trim() === "" ? hash : `${hash}-dirty`;
}
