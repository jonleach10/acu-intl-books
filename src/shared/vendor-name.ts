// What a vendor's name may hold, and the words for one that can't be used. Pure.

/**
 * Why a vendor's name, trimmed, can't be used, or null. It goes into the receipt's name, where "_" parts the name and
 * "/" can't stand (validateManifest).
 */
export function vendorNameProblem(vendor: string): string | null {
  if (vendor === "") return "Type the vendor's name.";
  return /[/_]/.test(vendor) ? "A vendor name can't contain / or _." : null;
}
