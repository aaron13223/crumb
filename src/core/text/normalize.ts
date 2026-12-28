/** @fileoverview One normal form for food words, used by all searches. */

/**
 * Lower case, no accents, "&" as "and", other punctuation as spaces. Decimal
 * points and % stay ("1.5% milk"). Apostrophes disappear ("Lay's" is "lays").
 */
export function normalizeText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
    .replace(/[^\p{L}\p{N}.%]+/gu, ' ')
    .trim();
}

/** The words of a normalized text. */
export function wordsOf(normalized: string): string[] {
  return normalized === '' ? [] : normalized.split(' ');
}

/** Singular of a simple English plural. Other words are unchanged. */
export function singular(word: string): string {
  if (word.length <= 3 || /(ss|us)$/.test(word)) return word;
  if (/ies$/.test(word) && word.length > 4) return `${word.slice(0, -3)}y`;
  if (/(ch|sh|x|s|o)es$/.test(word)) return word.slice(0, -2);
  return word.endsWith('s') ? word.slice(0, -1) : word;
}

/** Makes a slug: `Blue Tokai Coffee` gives `blue-tokai-coffee`. */
export function slugify(text: string): string {
  return normalizeText(text)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}
