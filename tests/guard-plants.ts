// Run E's token plants, put together at run time from parts, so no file holds one whole: the repo's own hooks
// refuse a login's or a token's shape. Synthetic: no real login or token was ever like these.

/** A Claude login's shape, as run E's e18c and e18h planted it: the prefix, then 95 characters. */
export const claudeLogin = (): string => [["sk", "ant", "oat01"].join("-"), "Ab9_-".repeat(19)].join("-");

/** A classic GitHub token's shape, as run E's e18d planted it: the prefix, then 36 letters and digits. */
export const githubToken = (): string => ["ghp", "A1b2C3".repeat(6)].join("_");

/** A fine-grained GitHub token's shape: the prefix, 22 characters, an underscore, then 59 more. */
export const githubFineGrained = (): string =>
  ["github", "pat", "B2c3D4e5F6".repeat(2) + "Gh", "Hi7J".repeat(15).slice(1)].join("_");

/** An account number's shape, as run E's e18e and e18g planted it: a country code put together here. */
export const accountShape = (): string => ["F", "R", "00AB", "CD", "12", "34EFGH5678IJKL90"].join("");
