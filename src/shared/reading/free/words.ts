// Free reading: words in a scan's text, matched the same way everywhere. Pure.

/**
 * Lower case, with ä ö ü ß written out (ae oe ue ss) and other diacritics dropped, so "Rückgeld" and
 * "RUECKGELD" fold alike, and "Café" meets "Cafe".
 */
export function fold(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "");
}

/**
 * A pattern for folded words standing on their own: not inside a longer word or number. A space in a word
 * stands for any run of spaces.
 */
export function wordPattern(words: readonly string[], flags = "u"): RegExp {
  const alternatives = words.map((w) => escape(w).replace(/ /g, String.raw`\s+`)).join("|");
  return new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${alternatives})(?![\p{L}\p{N}])`, flags);
}

function escape(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
}
