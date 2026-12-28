/**
 * @fileoverview In-memory matching for the small sources (own foods, recipes,
 * saved meals). The catalog uses FTS5 instead.
 */
import type {FoodItem} from '../../schemas/foods.ts';
import type {FindQuery} from '../contracts/food_lookup.ts';
import {normalizeText, singular, wordsOf} from './normalize.ts';

const MIN_SIMILARITY = 0.45;

function trigrams(text: string): Set<string> {
  const padded = `  ${text} `;
  const result = new Set<string>();
  for (let i = 0; i + 3 <= padded.length; i++) {
    result.add(padded.slice(i, i + 3));
  }
  return result;
}

/** Share of common letter groups (Dice), 0 to 1. */
export function similarity(a: string, b: string): number {
  const left = trigrams(a);
  const right = trigrams(b);
  let common = 0;
  for (const gram of left) if (right.has(gram)) common++;
  return (2 * common) / (left.size + right.size);
}

/** True when the words of `phrase` are next to each other in `name`. */
export function hasPhrase(name: string, phrase: string): boolean {
  const singularOf = (text: string) => wordsOf(text).map(singular).join(' ');
  return ` ${singularOf(name)} `.includes(` ${singularOf(phrase)} `);
}

/**
 * True when a value contains the text of a list filter. A filter with only
 * signs, such as "_", has no words, so it is compared as it is.
 */
export function listTextMatches(
  values: readonly (string | null)[],
  text: string | undefined,
): boolean {
  if (text === undefined || text.trim() === '') return true;
  const needle = normalizeText(text);
  return values.some(
    value =>
      value !== null &&
      (needle === ''
        ? value.includes(text.trim())
        : normalizeText(value).includes(needle)),
  );
}

/** Finds foods by name or other name. The shortest names come first. */
export function matchItems(
  items: readonly FoodItem[],
  query: FindQuery,
): FoodItem[] {
  const scored: Array<{item: FoodItem; score: number}> = [];
  for (const item of items) {
    let best = 0;
    for (const name of [item.name, ...item.aliases]) {
      const norm = normalizeText(
        item.brand === null ? name : `${item.brand} ${name}`,
      );
      if (query.mode === 'typo') {
        const score = Math.max(
          similarity(query.text, norm),
          similarity(query.text, normalizeText(name)),
        );
        if (score >= MIN_SIMILARITY) best = Math.max(best, score);
      } else if (
        query.wordGroups.length > 0 &&
        query.wordGroups.every(group => group.some(w => hasPhrase(norm, w)))
      ) {
        best = Math.max(best, 1 / (1 + wordsOf(norm).length));
      }
    }
    if (best > 0) scored.push({item, score: best});
  }
  return scored
    .sort((a, b) => b.score - a.score || (a.item.name < b.item.name ? -1 : 1))
    .slice(0, query.limit)
    .map(s => s.item);
}
