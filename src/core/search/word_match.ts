/** @fileoverview Word-level matching shared by catalog ranking and the sure rule. */
import type {FoodItem} from '../../schemas/foods.ts';
import {normalizeText, singular, wordsOf} from '../text/normalize.ts';

const SMALL_BRAND_WORDS = new Set(['a', 'an', 'and', 'of', 'the']);
const DRY_MARKERS = new Set(['dried', 'dry', 'raw', 'uncooked']);
const MARKET_WORDS = new Set([
  'au',
  'aus',
  'australia',
  'ca',
  'canada',
  'eg',
  'egypt',
  'id',
  'ind',
  'india',
  'indonesia',
  'jp',
  'japan',
  'my',
  'malaysia',
  'nz',
  'sg',
  'singapore',
  'th',
  'thai',
  'thailand',
  'uae',
  'uk',
  'us',
  'usa',
  'za',
]);

const ALLOWED_EXTRAS = new Set([
  'plain',
  'regular',
  'fresh',
  'simple',
  'natural',
  'classic',
  'original',
  'pure',
]);

// These change what the food is, so they are never allowed as silent extras.
const CHANGES_FOOD = new Set([
  'raw',
  'dry',
  'dried',
  'cooked',
  'boiled',
  'fried',
  'grilled',
  'roasted',
  'baked',
  'steamed',
  'with',
  'without',
  'box',
  'sugar',
  'free',
  'diet',
  'low',
  'fat',
  'no',
  'added',
  'extra',
  'large',
  'small',
  'medium',
  'mini',
  'jumbo',
  'spicy',
  'sweet',
  'salted',
  'unsalted',
  'chocolate',
  'vanilla',
  'masala',
  'tadka',
  'makhani',
  'butter',
  'cheese',
  'cream',
  'milk',
  'oil',
  'ghee',
]);

/** Words of a text after normalization and simple singularization. */
export function singularWords(text: string): string[] {
  return wordsOf(normalizeText(text)).map(singular);
}

/** True when `phrase` appears next to itself inside `haystack`. */
export function containsPhrase(
  haystack: readonly string[],
  phrase: readonly string[],
): boolean {
  if (phrase.length === 0 || phrase.length > haystack.length) return false;
  for (let start = 0; start + phrase.length <= haystack.length; start++) {
    let matches = true;
    for (let offset = 0; offset < phrase.length; offset++) {
      if (haystack[start + offset] !== phrase[offset]) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }
  return false;
}

/** True when one term of a request-word group appears in `haystack`. */
export function groupMatchesWords(
  group: readonly string[],
  haystack: readonly string[],
): boolean {
  return group.some(term => containsPhrase(haystack, singularWords(term)));
}

function compactWords(words: readonly string[]): string {
  return words.join('');
}

function oneEditApart(left: string, right: string): boolean {
  if (left === right) return true;
  if (Math.abs(left.length - right.length) > 1) return false;
  if (left.length === right.length) {
    let differences = 0;
    for (let index = 0; index < left.length; index++) {
      if (left[index] !== right[index]) differences++;
    }
    return differences <= 1;
  }
  const shorter = left.length < right.length ? left : right;
  const longer = left.length < right.length ? right : left;
  let shorterIndex = 0;
  let longerIndex = 0;
  let skipped = false;
  while (shorterIndex < shorter.length && longerIndex < longer.length) {
    if (shorter[shorterIndex] === longer[longerIndex]) {
      shorterIndex++;
      longerIndex++;
    } else {
      if (skipped) return false;
      skipped = true;
      longerIndex++;
    }
  }
  return true;
}

function wordsNearlyEqual(left: string, right: string): boolean {
  if (left === right) return true;
  const leftCompact = compactWords([left]);
  const rightCompact = compactWords([right]);
  if (leftCompact === rightCompact) return true;
  if (Math.min(leftCompact.length, rightCompact.length) < 4) return false;
  return oneEditApart(leftCompact, rightCompact);
}

/** True when the request itself asks for a dry or raw food. */
export function hasDryMarker(query: string): boolean {
  return singularWords(query).some(word => DRY_MARKERS.has(word));
}

/** Brand words without a market suffix or bracket tag, normalized and singular. */
export function brandWordsOf(brand: string): string[] {
  const untagged = brand.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ');
  const words = singularWords(untagged).filter(
    word => !SMALL_BRAND_WORDS.has(word),
  );
  while (words.length > 1) {
    const last = words.at(-1);
    if (last === undefined || !MARKET_WORDS.has(last)) break;
    words.pop();
  }
  return words;
}

/** Singular brand words, plus one joined form when the brand has several words. */
export function brandWordForms(brand: string): string[] {
  const words = singularWords(brand);
  if (words.length <= 1) return words;
  const compact = compactWords(words);
  return words.includes(compact) ? words : [...words, compact];
}

/** True when the request text names this brand, allowing a longer brand name. */
export function brandMentionedInText(brand: string, text: string): boolean {
  const brandWords = brandWordsOf(brand);
  if (brandWords.length === 0) return false;
  const textWords = singularWords(text);
  const brandCompact = compactWords(brandWords);
  const textCompact = compactWords(textWords);
  if (brandCompact.length >= 3 && textCompact.includes(brandCompact)) {
    return true;
  }
  return brandWords.every(word =>
    textWords.some(textWord => wordsNearlyEqual(word, textWord)),
  );
}

/** True when a known request brand and a catalog brand name the same brand. */
export function brandsMatch(
  requestBrand: string,
  foodBrand: string | null,
): boolean {
  if (foodBrand === null) return false;
  const requestWords = brandWordsOf(requestBrand);
  const foodWords = brandWordsOf(foodBrand);
  if (requestWords.length === 0 || foodWords.length === 0) return false;
  const requestCompact = compactWords(requestWords);
  const foodCompact = compactWords(foodWords);
  if (requestCompact === foodCompact) return true;
  if (
    requestCompact.length >= 3 &&
    (foodCompact.startsWith(requestCompact) ||
      requestCompact.startsWith(foodCompact))
  ) {
    return true;
  }
  if (
    requestWords.length === foodWords.length &&
    requestWords.every((word, index) =>
      wordsNearlyEqual(word, foodWords[index] ?? ''),
    )
  ) {
    return true;
  }
  return oneEditApart(requestCompact, foodCompact);
}

/** True when one of the food's names contains the requested brand. */
export function nameHasBrand(food: FoodItem, requestBrand: string): boolean {
  const brandWords = brandWordsOf(requestBrand);
  if (brandWords.length === 0) return false;
  const brandCompact = compactWords(brandWords);
  return [food.name, ...food.aliases].some(name => {
    const nameWords = singularWords(name);
    if (containsPhrase(nameWords, brandWords)) return true;
    if (brandCompact.length < 3) return false;
    return compactWords(nameWords).includes(brandCompact);
  });
}

/** True when one of the names, with brand words, matches every group. */
export function namesMatchAllGroups(
  names: readonly string[],
  wordGroups: readonly (readonly string[])[],
  brandWords: readonly string[] = [],
): boolean {
  return names.some(name => {
    const haystack = [...singularWords(name), ...brandWords];
    return wordGroups.every(group => groupMatchesWords(group, haystack));
  });
}

/** True when one of the food's names, with its brand words, matches every group. */
export function foodMatchesAllGroups(
  food: FoodItem,
  wordGroups: readonly (readonly string[])[],
  brandWords: readonly string[] = [],
): boolean {
  return namesMatchAllGroups(
    [food.name, ...food.aliases],
    wordGroups,
    brandWords,
  );
}

/** True when one of the names is exactly the request, ignoring case and simple plurals. */
export function isExactNameIn(
  names: readonly string[],
  query: string,
): boolean {
  const queryWords = singularWords(query);
  if (queryWords.length === 0) return false;
  return names.some(name => {
    const nameWords = singularWords(name);
    return (
      nameWords.length === queryWords.length &&
      nameWords.every((word, index) => word === queryWords[index])
    );
  });
}

/** True when one of the food's names is exactly the request, ignoring case and simple plurals. */
export function isExactName(food: FoodItem, query: string): boolean {
  return isExactNameIn([food.name, ...food.aliases], query);
}

/** What the extra-word check found for a food. */
export interface ExtraWordCheck {
  /** True when at least one name has no extra word. */
  readonly fits: boolean;
  /** The extra words of the closest name, for a client warning. */
  readonly words: readonly string[];
}

function explainedWords(
  query: string,
  wordGroups: readonly (readonly string[])[],
  matchedBrand: string | null,
): Set<string> {
  const explained = new Set<string>();
  for (const word of singularWords(query)) explained.add(word);
  for (const group of wordGroups) {
    for (const term of group) {
      for (const word of singularWords(term)) explained.add(word);
    }
  }
  if (matchedBrand !== null) {
    for (const word of brandWordForms(matchedBrand)) explained.add(word);
  }
  for (const word of ALLOWED_EXTRAS) {
    if (!CHANGES_FOOD.has(word)) explained.add(word);
  }
  return explained;
}

function extraWordsInName(name: string, explained: Set<string>): string[] {
  const extra: string[] = [];
  for (const word of wordsOf(normalizeText(name))) {
    if (!explained.has(singular(word))) extra.push(word);
  }
  return extra;
}

/** Compares every name with the request words, synonyms and permitted extras. */
export function extraWordsForNames(
  names: readonly string[],
  query: string,
  wordGroups: readonly (readonly string[])[],
  matchedBrand: string | null,
): ExtraWordCheck {
  const explained = explainedWords(query, wordGroups, matchedBrand);
  let closest: string[] | null = null;
  for (const name of names) {
    const extra = extraWordsInName(name, explained);
    if (extra.length === 0) return {fits: true, words: []};
    if (closest === null || extra.length < closest.length) closest = extra;
  }
  return {fits: false, words: closest ?? []};
}

/**
 * Compares the words of every name of a food with the request words, their
 * synonyms, the matched brand and a small list of neutral extras.
 */
export function extraWordsForFood(
  food: FoodItem,
  query: string,
  wordGroups: readonly (readonly string[])[],
  matchedBrand: string | null,
): ExtraWordCheck {
  return extraWordsForNames(
    [food.name, ...food.aliases],
    query,
    wordGroups,
    matchedBrand,
  );
}

/**
 * True when one name of the food matches every request group and has no
 * unexplained word. The request, its synonyms, the matched brand and the
 * permitted extra words explain a word.
 */
export function fitWithoutExtraWords(
  food: FoodItem,
  query: string,
  wordGroups: readonly (readonly string[])[],
  matchedBrand: string | null,
): ExtraWordCheck {
  const explained = explainedWords(query, wordGroups, matchedBrand);
  const brandWords = matchedBrand === null ? [] : brandWordForms(matchedBrand);
  let closest: string[] | null = null;
  for (const name of [food.name, ...food.aliases]) {
    const haystack = [...singularWords(name), ...brandWords];
    if (!wordGroups.every(group => groupMatchesWords(group, haystack))) {
      continue;
    }
    const extra = extraWordsInName(name, explained);
    if (extra.length === 0) return {fits: true, words: []};
    if (closest === null || extra.length < closest.length) closest = extra;
  }
  return {fits: false, words: closest ?? []};
}
