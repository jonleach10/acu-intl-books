/** Loaded with import(), so the build puts it in a chunk beside server/index.js, as it does the Amazon port. */
export function thrownInAChunk(): never {
  throw new Error("CanaryMessageText for Erika Example");
}
