/** @fileoverview Searches the read-only food catalog. */
import {isCatalogKey} from '../../schemas/common.ts';
import type Database from 'better-sqlite3';
import type {Nutrients, ServingWeight} from '../../schemas/common.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import type {CatalogStore} from '../contracts/catalog.ts';
import type {FindQuery, FoodProvider} from '../contracts/food_lookup.ts';
import {similarity} from '../text/match.ts';
import {normalizeText, singular, wordsOf} from '../text/normalize.ts';
import {rememberRank} from './catalog_rank.ts';
import {
  brandMentionedInText,
  brandWordForms,
  brandWordsOf,
  extraWordsForNames,
  hasDryMarker,
  isExactNameIn,
  namesMatchAllGroups,
  prefixMatchedWords,
  prefixNameMatchesGroups,
  RARE_WORD_MAX,
  singularWords,
} from './word_match.ts';

const MIN_SIMILARITY = 0.45;
const RANK_FALLBACK = 1_000_000_000;
const MAX_RARE_TRIGRAMS = 6;
const ALL_GROUPS_TYPO_LIMIT = 8;
const BRAND_ROW_CHUNK = 500;
const FOOD_COLUMNS = `f.id, f.food_key, f.name, f.brand, f.rank, f.kcal,
  f.protein_g, f.carbs_g, f.fat_g, f.fibre_g, f.sugar_g, f.sodium_mg,
  f.micros_json, f.flags_json, f.blocked`;

interface FoodRow {
  readonly id: number;
  readonly food_key: string;
  readonly name: string;
  readonly brand: string | null;
  readonly rank: number | null;
  readonly kcal: number | null;
  readonly protein_g: number | null;
  readonly carbs_g: number | null;
  readonly fat_g: number | null;
  readonly fibre_g: number | null;
  readonly sugar_g: number | null;
  readonly sodium_mg: number | null;
  readonly micros_json: string;
  readonly flags_json: string;
  readonly blocked: number;
}

interface WordCandidateRow {
  readonly id: number;
  readonly food_key: string;
  readonly name: string;
  readonly brand: string | null;
  readonly kcal: number | null;
  readonly flags_json: string;
  readonly fts_score: number;
  readonly source_position: number;
  readonly rank: number | null;
}

interface TypoFoodRow {
  readonly id: number;
  readonly food_key: string;
  readonly name: string;
  readonly brand: string | null;
  readonly fts_score: number;
  readonly source_position: number;
  readonly rank: number | null;
  readonly matched_name: string;
}

interface NameRow {
  readonly food_id: number;
  readonly name: string;
}

interface WeightRow {
  readonly food_id: number;
  readonly unit: string;
  readonly grams: number;
}

interface RankedFood {
  /** Number of names. A usual food has more names than a rare copy of it. */
  readonly nameCount: number;
  readonly id: number;
  readonly foodKey: string;
  readonly exact: boolean;
  readonly extraWords: number;
  readonly brandTier: number;
  readonly kcalKnown: boolean;
  readonly dryDemoted: boolean;
  readonly score: number;
  readonly rank: number | null;
  readonly sourcePosition: number;
}

interface PrefixFoodRow extends FoodRow {
  readonly fts_score: number;
  readonly source_position: number;
  readonly word_count: number;
}

interface PrefixRankedFood {
  readonly row: PrefixFoodRow;
  readonly exact: boolean;
  readonly extraWords: number;
  readonly brandTier: number;
  readonly kcalKnown: boolean;
  readonly dryDemoted: boolean;
  readonly nameWords: number;
  readonly nameLength: number;
  readonly rank: number | null;
  readonly matchedFrequency: number;
  readonly score: number;
  readonly sourcePosition: number;
}

interface BrandEntry {
  readonly tokens: readonly string[];
  readonly compact: string;
  readonly ids: readonly number[];
}

interface BrandIndex {
  readonly byToken: ReadonlyMap<string, readonly BrandEntry[]>;
  readonly byTokenPrefix: ReadonlyMap<string, readonly BrandEntry[]>;
  readonly byCompact: ReadonlyMap<string, readonly BrandEntry[]>;
  readonly byCompactTrigram: ReadonlyMap<string, readonly BrandEntry[]>;
  readonly size: number;
}

interface TypoLetterGroups {
  readonly perWord: readonly (readonly string[])[];
  readonly all: readonly string[];
}

interface TypoRankedFood {
  readonly row: TypoFoodRow;
  readonly exact: boolean;
  readonly similarity: number;
}

function parseMicros(text: string): Record<string, number> {
  const value: unknown = JSON.parse(text);
  const result: Record<string, number> = {};
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'number') result[key] = item;
    }
  }
  return result;
}

function parseFlags(text: string): string[] {
  const value: unknown = JSON.parse(text);
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function buildFood(
  row: FoodRow,
  names: readonly string[],
  weights: readonly ServingWeight[],
  sourcePosition: number,
): FoodItem {
  const mainIndex = names.indexOf(row.name);
  const aliases =
    mainIndex === -1
      ? [...names]
      : [...names.slice(0, mainIndex), ...names.slice(mainIndex + 1)];
  const flags = parseFlags(row.flags_json);
  if (row.blocked === 1 && !flags.includes('blocked')) flags.push('blocked');
  const nutrients: Nutrients = {
    kcal: row.kcal,
    protein_g: row.protein_g,
    carbs_g: row.carbs_g,
    fat_g: row.fat_g,
    fibre_g: row.fibre_g,
    sugar_g: row.sugar_g,
    sodium_mg: row.sodium_mg,
    micros: parseMicros(row.micros_json),
  };
  const food: FoodItem = {
    food_key: row.food_key,
    kind: 'catalog',
    name: row.name,
    aliases,
    brand: row.brand,
    basis: 'per_100g',
    serving_grams: null,
    nutrients,
    serving_weights: [...weights],
    estimate: false,
    flags,
    source_note: null,
  };
  rememberRank(food, row.rank, sourcePosition);
  return food;
}

function quoteFts(term: string): string {
  return `"${term.replaceAll('"', '""')}"`;
}

function hasWordCharacter(term: string): boolean {
  return /[\p{L}\p{N}]/u.test(term);
}

function simplePlurals(word: string): string[] {
  if (word.length <= 1) return [word];
  if (/[^aeiou]y$/.test(word)) return [`${word.slice(0, -1)}ies`];
  if (/(s|x|z|ch|sh)$/.test(word)) return [`${word}es`];
  if (/o$/.test(word)) return [`${word}es`, `${word}s`];
  return [`${word}s`];
}

function ftsTermVariants(term: string): string[] {
  const normalized = normalizeText(term);
  if (!hasWordCharacter(normalized)) return [];
  const words = wordsOf(normalized);
  const singularized = words.map(singular);
  const forms = new Set<string>([normalized, singularized.join(' ')]);
  const last = singularized.at(-1);
  if (last !== undefined) {
    const prefix = singularized.slice(0, -1);
    for (const plural of simplePlurals(last)) {
      forms.add([...prefix, plural].join(' '));
    }
  }
  return [...forms];
}

function wordsFtsQuery(
  wordGroups: readonly (readonly string[])[],
): string | null {
  const groups: string[] = [];
  for (const group of wordGroups) {
    const forms = new Set<string>();
    for (const term of group) {
      for (const form of ftsTermVariants(term)) forms.add(form);
    }
    if (forms.size === 0) return null;
    groups.push(`(${[...forms].map(quoteFts).join(' OR ')})`);
  }
  return groups.length === 0 ? null : groups.join(' AND ');
}

function prefixWordsFtsQuery(
  wordGroups: readonly (readonly string[])[],
): string | null {
  if (wordGroups.length === 0) return null;
  const groups: string[] = [];
  for (let index = 0; index < wordGroups.length; index++) {
    const group = wordGroups[index];
    if (group === undefined) continue;
    const forms = new Set<string>();
    if (index === wordGroups.length - 1) {
      for (const term of group) {
        const words = wordsOf(normalizeText(term));
        const last = words.at(-1);
        if (last === undefined || !hasWordCharacter(last)) continue;
        forms.add(`${last}*`);
        const simple = singular(last);
        if (simple !== last && hasWordCharacter(simple))
          forms.add(`${simple}*`);
      }
    } else {
      for (const term of group) {
        for (const form of ftsTermVariants(term)) forms.add(form);
      }
    }
    if (forms.size === 0) return null;
    groups.push(
      `(${[...forms]
        .map(form =>
          form.endsWith('*')
            ? `${quoteFts(form.slice(0, -1))}*`
            : quoteFts(form),
        )
        .join(' OR ')})`,
    );
  }
  return groups.length === 0 ? null : groups.join(' AND ');
}

function typoLetterGroups(text: string): TypoLetterGroups {
  const normalized = normalizeText(text);
  const perWord: string[][] = [];
  const all = new Set<string>();
  for (const word of wordsOf(normalized)) {
    const groups: string[] = [];
    for (let index = 0; index + 3 <= word.length; index++) {
      const group = word.slice(index, index + 3);
      if (/^[\p{L}\p{N}]{3}$/u.test(group) && !groups.includes(group)) {
        groups.push(group);
      }
    }
    if (groups.length === 0) continue;
    perWord.push(groups);
    for (const group of groups) all.add(group);
  }
  return {perWord, all: [...all]};
}

function tightTrigramQuery(
  perWord: readonly (readonly string[])[],
): string | null {
  const parts = perWord
    .filter(groups => groups.length > 0)
    .map(groups => `(${groups.map(quoteFts).join(' OR ')})`);
  return parts.length === 0 ? null : parts.join(' AND ');
}

const VOCAB_DATABASES = new WeakSet<Database.Database>();
const VOCAB_CHUNK = 400;
const MAX_CACHED_WORDS = 20_000;

function editDistance(left: string, right: string, max: number): number {
  if (Math.abs(left.length - right.length) > max) return max + 1;
  const rows: number[][] = Array.from({length: left.length + 1}, () =>
    Array.from({length: right.length + 1}, () => 0),
  );
  for (let index = 0; index <= left.length; index++) {
    const row = rows[index];
    if (row !== undefined) row[0] = index;
  }
  const first = rows[0];
  if (first !== undefined) {
    for (let index = 0; index <= right.length; index++) first[index] = index;
  }
  for (let rowIndex = 1; rowIndex <= left.length; rowIndex++) {
    const row = rows[rowIndex];
    const previous = rows[rowIndex - 1];
    if (row === undefined || previous === undefined) continue;
    for (let column = 1; column <= right.length; column++) {
      const cost = left[rowIndex - 1] === right[column - 1] ? 0 : 1;
      let value = Math.min(
        (previous[column] ?? max + 1) + 1,
        (row[column - 1] ?? max + 1) + 1,
        (previous[column - 1] ?? max + 1) + cost,
      );
      if (
        rowIndex > 1 &&
        column > 1 &&
        left[rowIndex - 1] === right[column - 2] &&
        left[rowIndex - 2] === right[column - 1]
      ) {
        const diagonal = rows[rowIndex - 2]?.[column - 2] ?? max + 1;
        value = Math.min(value, diagonal + 1);
      }
      row[column] = value;
    }
  }
  return rows[left.length]?.[right.length] ?? max + 1;
}

function editNeighbors(word: string): string[] {
  if (word.length < 3 || word.length > 32) return [];
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const result = new Set<string>();
  for (let index = 0; index < word.length; index++) {
    result.add(word.slice(0, index) + word.slice(index + 1));
    for (const letter of letters) {
      if (letter !== word[index]) {
        result.add(word.slice(0, index) + letter + word.slice(index + 1));
      }
    }
  }
  for (let index = 0; index <= word.length; index++) {
    for (const letter of letters) {
      result.add(word.slice(0, index) + letter + word.slice(index));
    }
  }
  for (let index = 0; index + 1 < word.length; index++) {
    const left = word[index];
    const right = word[index + 1];
    if (left !== undefined && right !== undefined && left !== right) {
      result.add(word.slice(0, index) + right + left + word.slice(index + 2));
    }
  }
  result.delete(word);
  return [...result];
}

function ensureVocab(db: Database.Database): boolean {
  if (VOCAB_DATABASES.has(db)) return true;
  try {
    db.exec(
      'CREATE VIRTUAL TABLE temp.name_words_vocab USING fts5vocab(main, name_words, row)',
    );
    VOCAB_DATABASES.add(db);
    return true;
  } catch {
    return false;
  }
}

function compareSameSourceRank(
  leftSource: number,
  leftRank: number | null,
  rightSource: number,
  rightRank: number | null,
): number {
  if (leftSource !== rightSource) return 0;
  const leftValue = leftRank ?? RANK_FALLBACK;
  const rightValue = rightRank ?? RANK_FALLBACK;
  return leftValue === rightValue ? 0 : leftValue - rightValue;
}

function compareRankedFood(left: RankedFood, right: RankedFood): number {
  if (left.dryDemoted !== right.dryDemoted) {
    return left.dryDemoted ? 1 : -1;
  }
  if (left.exact !== right.exact) return left.exact ? -1 : 1;
  if (left.extraWords !== right.extraWords) {
    return left.extraWords - right.extraWords;
  }
  if (left.brandTier !== right.brandTier) {
    return right.brandTier - left.brandTier;
  }
  if (left.kcalKnown !== right.kcalKnown) return left.kcalKnown ? -1 : 1;
  if (left.sourcePosition !== right.sourcePosition) {
    return left.sourcePosition - right.sourcePosition;
  }
  if (left.exact && right.exact) {
    const rank = compareSameSourceRank(
      left.sourcePosition,
      left.rank,
      right.sourcePosition,
      right.rank,
    );
    if (rank !== 0) return rank;
    if (left.nameCount !== right.nameCount) {
      return right.nameCount - left.nameCount;
    }
  }
  if (left.score !== right.score) return left.score - right.score;
  const rank = compareSameSourceRank(
    left.sourcePosition,
    left.rank,
    right.sourcePosition,
    right.rank,
  );
  if (rank !== 0) return rank;
  if (left.foodKey === right.foodKey) return 0;
  return left.foodKey < right.foodKey ? -1 : 1;
}

function comparePrefixRankedFood(
  left: PrefixRankedFood,
  right: PrefixRankedFood,
): number {
  if (left.dryDemoted !== right.dryDemoted) {
    return left.dryDemoted ? 1 : -1;
  }
  if (left.extraWords !== right.extraWords) {
    return left.extraWords - right.extraWords;
  }
  if (left.brandTier !== right.brandTier) {
    return right.brandTier - left.brandTier;
  }
  if (left.matchedFrequency !== right.matchedFrequency) {
    return right.matchedFrequency - left.matchedFrequency;
  }
  const leftRank = left.rank ?? RANK_FALLBACK;
  const rightRank = right.rank ?? RANK_FALLBACK;
  if (leftRank !== rightRank) return leftRank - rightRank;
  if (left.nameWords !== right.nameWords) {
    return left.nameWords - right.nameWords;
  }
  if (left.nameLength !== right.nameLength) {
    return left.nameLength - right.nameLength;
  }
  if (left.score !== right.score) return left.score - right.score;
  if (left.sourcePosition !== right.sourcePosition) {
    return left.sourcePosition - right.sourcePosition;
  }
  if (left.row.food_key === right.row.food_key) return 0;
  return left.row.food_key < right.row.food_key ? -1 : 1;
}

function loadNames(
  db: Database.Database,
  foodIds: readonly number[],
): Map<number, string[]> {
  const names = new Map<number, string[]>();
  if (foodIds.length === 0) return names;
  const placeholders = foodIds.map(() => '?').join(',');
  const nameRows = db
    .prepare(
      `SELECT food_id, name FROM food_names
       WHERE food_id IN (${placeholders}) ORDER BY food_id, id`,
    )
    .all(...foodIds) as NameRow[];
  for (const row of nameRows) {
    const list = names.get(row.food_id) ?? [];
    list.push(row.name);
    names.set(row.food_id, list);
  }
  return names;
}

function loadWeights(
  db: Database.Database,
  foodIds: readonly number[],
): Map<number, ServingWeight[]> {
  const weights = new Map<number, ServingWeight[]>();
  if (foodIds.length === 0) return weights;
  const placeholders = foodIds.map(() => '?').join(',');
  const weightRows = db
    .prepare(
      `SELECT food_id, unit, grams FROM serving_weights
       WHERE food_id IN (${placeholders}) ORDER BY food_id, position`,
    )
    .all(...foodIds) as WeightRow[];
  for (const row of weightRows) {
    const list = weights.get(row.food_id) ?? [];
    list.push({unit: row.unit, grams: row.grams});
    weights.set(row.food_id, list);
  }
  return weights;
}

function loadFoodRowsById(
  db: Database.Database,
  foodIds: readonly number[],
): Map<number, FoodRow> {
  const result = new Map<number, FoodRow>();
  if (foodIds.length === 0) return result;
  const placeholders = foodIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT ${FOOD_COLUMNS} FROM foods f WHERE f.id IN (${placeholders})`,
    )
    .all(...foodIds) as FoodRow[];
  for (const row of rows) result.set(row.id, row);
  return result;
}

function orderedNames(mainName: string, names: readonly string[]): string[] {
  const mainIndex = names.indexOf(mainName);
  if (mainIndex === -1) return [mainName, ...names];
  return [
    mainName,
    ...names.slice(0, mainIndex),
    ...names.slice(mainIndex + 1),
  ];
}

function bestSimilarity(
  query: string,
  matchedName: string,
  name: string,
  brand: string | null,
): number {
  let best = 0;
  for (const candidate of [matchedName, name]) {
    best = Math.max(best, similarity(query, normalizeText(candidate)));
    if (brand !== null) {
      best = Math.max(
        best,
        similarity(query, normalizeText(`${brand} ${candidate}`)),
      );
    }
  }
  return best;
}

function uniqueTypoRows(
  rows: readonly TypoFoodRow[],
  limit: number,
): TypoFoodRow[] {
  const seen = new Set<number>();
  const unique: TypoFoodRow[] = [];
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    unique.push(row);
    if (unique.length >= limit) break;
  }
  return unique;
}

/** Food lookup and search over the catalog database. */
export class CatalogProvider implements FoodProvider {
  readonly kinds = ['catalog'] as const;
  readonly prefixSearch = true;
  private readonly store: CatalogStore;
  private readonly brandIndexes = new WeakMap<Database.Database, BrandIndex>();
  private readonly sourcePositions = new WeakMap<
    Database.Database,
    Map<string, number>
  >();
  private readonly trigramCounts = new WeakMap<
    Database.Database,
    Map<string, number>
  >();
  private readonly wordCountCaches = new WeakMap<
    Database.Database,
    Map<string, number>
  >();
  private readonly exactWordCounts = new WeakMap<
    Database.Database,
    Map<string, number>
  >();
  private readonly rareLimits = new WeakMap<Database.Database, number>();
  private readonly nameTotals = new WeakMap<Database.Database, number>();

  constructor(store: CatalogStore) {
    this.store = store;
  }

  get(foodKey: string): FoodItem | null {
    if (!isCatalogKey(foodKey)) return null;
    const db = this.store.current();
    if (db === null) return null;
    let row = this.foodRowByKey(db, foodKey);
    if (row === undefined) {
      const present = db
        .prepare('SELECT food_key FROM old_keys WHERE old_key = ?')
        .pluck()
        .get(foodKey) as string | undefined;
      if (present !== undefined) row = this.foodRowByKey(db, present);
    }
    if (row === undefined) return null;
    const nameRows = db
      .prepare('SELECT name FROM food_names WHERE food_id = ? ORDER BY id')
      .pluck()
      .all(row.id) as string[];
    const weightRows = db
      .prepare(
        `SELECT unit, grams FROM serving_weights
         WHERE food_id = ? ORDER BY position`,
      )
      .all(row.id) as ServingWeight[];
    return buildFood(
      row,
      nameRows,
      weightRows,
      this.sourcePositionFor(db, row.food_key),
    );
  }

  private foodRowByKey(
    db: Database.Database,
    foodKey: string,
  ): FoodRow | undefined {
    return db
      .prepare(`SELECT ${FOOD_COLUMNS} FROM foods f WHERE f.food_key = ?`)
      .get(foodKey) as FoodRow | undefined;
  }

  private sourcePositionFor(db: Database.Database, foodKey: string): number {
    let positions = this.sourcePositions.get(db);
    if (positions === undefined) {
      positions = new Map<string, number>();
      const rows = db
        .prepare('SELECT prefix, position FROM sources')
        .all() as Array<{readonly prefix: string; readonly position: number}>;
      for (const row of rows) positions.set(row.prefix, row.position);
      this.sourcePositions.set(db, positions);
    }
    const colon = foodKey.indexOf(':');
    const prefix = colon === -1 ? '' : foodKey.slice(0, colon);
    return positions.get(prefix) ?? 0;
  }

  wordCount(word: string): number {
    return this.wordCounts([word])[0] ?? 0;
  }

  wordCounts(words: readonly string[]): readonly number[] {
    const db = this.store.current();
    if (db === null) return words.map(() => 0);
    let cache = this.wordCountCaches.get(db);
    // The parts of a joined word go in too, so a long run must not fill memory.
    if (cache !== undefined && cache.size > MAX_CACHED_WORDS) cache.clear();
    if (cache === undefined) {
      cache = new Map<string, number>();
      this.wordCountCaches.set(db, cache);
    }
    const normalized = words.map(normalizeText);
    const result = normalized.map(word =>
      word === '' ? 0 : (cache.get(word) ?? -1),
    );
    const missing = new Map<string, string[]>();
    for (let index = 0; index < normalized.length; index++) {
      const word = normalized[index];
      if (word === undefined || word === '' || result[index] !== -1) continue;
      missing.set(word, ftsTermVariants(word));
    }
    if (missing.size > 0) {
      const allForms = new Set<string>();
      for (const forms of missing.values()) {
        for (const form of forms) allForms.add(form);
      }
      const counts = new Map<string, number>();
      if (ensureVocab(db)) {
        const rows = this.vocabRows(db, [...allForms]);
        for (const [term, count] of rows) counts.set(term, count);
      } else {
        const countStatement = db
          .prepare('SELECT count(*) FROM name_words WHERE name_words MATCH ?')
          .pluck();
        for (const form of allForms) {
          try {
            counts.set(form, Number(countStatement.get(quoteFts(form)) ?? 0));
          } catch {
            counts.set(form, 0);
          }
        }
      }
      for (const [word, forms] of missing) {
        let best = 0;
        for (const form of forms) {
          best = Math.max(best, counts.get(form) ?? 0);
        }
        cache.set(word, best);
      }
    }
    return result.map((value, index) => {
      if (value !== -1) return value;
      return cache.get(normalized[index] ?? '') ?? 0;
    });
  }

  isRareWord(word: string): boolean {
    const db = this.store.current();
    if (db === null) return false;
    return this.wordCount(word) <= this.rareLimit(db);
  }

  isRareNameWord(word: string): boolean {
    const db = this.store.current();
    if (db === null) return false;
    if (this.nameTotal(db) < 1000) return false;
    const normalized = normalizeText(word);
    if (normalized === '') return false;
    return this.exactWordCount(db, normalized) <= this.rareLimit(db);
  }

  private nameTotal(db: Database.Database): number {
    const cached = this.nameTotals.get(db);
    if (cached !== undefined) return cached;
    const total = Number(
      db.prepare('SELECT count(*) FROM food_names').pluck().get() ?? 0,
    );
    this.nameTotals.set(db, total);
    return total;
  }

  private exactWordCount(db: Database.Database, word: string): number {
    const normalized = normalizeText(word);
    if (normalized === '') return 0;
    let cache = this.exactWordCounts.get(db);
    if (cache === undefined) {
      cache = new Map<string, number>();
      this.exactWordCounts.set(db, cache);
    }
    const cached = cache.get(normalized);
    if (cached !== undefined) return cached;
    const counts = this.exactWordCountsFor(db, [normalized]);
    return counts.get(normalized) ?? 0;
  }

  private exactWordCountsFor(
    db: Database.Database,
    words: readonly string[],
  ): Map<string, number> {
    let cache = this.exactWordCounts.get(db);
    if (cache === undefined) {
      cache = new Map<string, number>();
      this.exactWordCounts.set(db, cache);
    }
    const result = new Map<string, number>();
    const missing = new Set<string>();
    for (const word of words) {
      const normalized = normalizeText(word);
      if (normalized === '') continue;
      const cached = cache.get(normalized);
      if (cached !== undefined) {
        result.set(normalized, cached);
      } else {
        missing.add(normalized);
      }
    }
    if (missing.size > 0) {
      const unique = [...missing];
      if (ensureVocab(db)) {
        const rows = this.vocabRows(db, unique);
        for (const term of unique) {
          const count = rows.get(term) ?? 0;
          cache.set(term, count);
          result.set(term, count);
        }
      } else {
        const countStatement = db
          .prepare('SELECT count(*) FROM name_words WHERE name_words MATCH ?')
          .pluck();
        for (const term of unique) {
          let count = 0;
          try {
            count = Number(countStatement.get(quoteFts(term)) ?? 0);
          } catch {
            count = 0;
          }
          cache.set(term, count);
          result.set(term, count);
        }
      }
    }
    return result;
  }

  private rareLimit(db: Database.Database): number {
    const cached = this.rareLimits.get(db);
    if (cached !== undefined) return cached;
    const total = this.nameTotal(db);
    const limit = Math.max(
      2,
      Math.min(RARE_WORD_MAX, Math.floor(total / 10_000)),
    );
    this.rareLimits.set(db, limit);
    return limit;
  }

  private prefixWordCount(db: Database.Database, word: string): number {
    try {
      return Number(
        db
          .prepare('SELECT count(*) FROM name_words WHERE name_words MATCH ?')
          .pluck()
          .get(`${quoteFts(word)}*`) ?? 0,
      );
    } catch {
      return 0;
    }
  }

  repairQuery(text: string): string | null {
    const db = this.store.current();
    if (db === null || !ensureVocab(db)) return null;
    const tokens = wordsOf(normalizeText(text));
    if (tokens.length === 0) return null;
    const minDoc = this.rareLimit(db);
    const corrected: string[] = [];
    let changed = false;
    for (const token of tokens) {
      if (/\d/.test(token) || token.length < 3 || token.length > 12) {
        corrected.push(token);
        continue;
      }
      const count = this.wordCount(token);
      if (count > minDoc) {
        corrected.push(token);
        continue;
      }
      if (
        token.length <= 4 &&
        this.prefixWordCount(db, singular(token)) >= minDoc
      ) {
        corrected.push(token);
        continue;
      }
      const replacement = this.repairWord(db, token, count, minDoc);
      if (replacement === null) {
        corrected.push(token);
        continue;
      }
      changed = true;
      corrected.push(replacement);
    }
    return changed ? corrected.join(' ') : null;
  }

  private repairWord(
    db: Database.Database,
    token: string,
    count: number,
    minDoc: number,
  ): string | null {
    const base = singular(token);
    const lookup = base.length >= 3 ? base : token;
    const candidates = new Map<string, number>();
    const neighborHits = this.vocabRows(db, editNeighbors(lookup));
    const secondStep: string[] = [];
    for (const [term, doc] of neighborHits) {
      if (doc > 0 && term !== lookup && secondStep.length < 4) {
        secondStep.push(term);
      }
      if (doc > count && doc >= minDoc) candidates.set(term, doc);
    }
    let bestDoc = 0;
    for (const doc of candidates.values()) bestDoc = Math.max(bestDoc, doc);
    if (bestDoc < 50 && lookup.length <= 8) {
      const moreNeighbors = new Set<string>();
      for (const term of secondStep.slice(0, 4)) {
        for (const near of editNeighbors(term)) moreNeighbors.add(near);
      }
      for (const [term, doc] of this.vocabRows(db, [...moreNeighbors])) {
        if (term === token || term === lookup) continue;
        if (doc <= count || doc < minDoc) continue;
        const distance = editDistance(lookup, term, 2);
        if (distance > 2) continue;
        if (distance === 2 && similarity(lookup, term) < MIN_SIMILARITY) {
          continue;
        }
        candidates.set(term, doc);
      }
    }
    if (candidates.size === 0) return null;
    const ranked = [...candidates.entries()]
      .map(([term, doc]) => ({
        term,
        doc,
        similarity: similarity(lookup, term),
        distance: editDistance(lookup, term, 2),
      }))
      .sort(
        (left, right) =>
          left.distance - right.distance ||
          right.similarity - left.similarity ||
          right.doc - left.doc ||
          Math.abs(left.term.length - lookup.length) -
            Math.abs(right.term.length - lookup.length) ||
          (left.term < right.term ? -1 : 1),
      );
    return ranked[0]?.term ?? null;
  }

  private vocabRows(
    db: Database.Database,
    terms: readonly string[],
  ): Map<string, number> {
    const result = new Map<string, number>();
    const unique = [...new Set(terms)].filter(term => term !== '');
    for (let start = 0; start < unique.length; start += VOCAB_CHUNK) {
      const chunk = unique.slice(start, start + VOCAB_CHUNK);
      const marks = chunk.map(() => '?').join(',');
      const rows = db
        .prepare(
          `SELECT term, doc FROM temp.name_words_vocab WHERE term IN (${marks})`,
        )
        .all(...chunk) as Array<{readonly term: string; readonly doc: number}>;
      for (const row of rows) result.set(row.term, row.doc);
    }
    return result;
  }

  find(query: FindQuery): FoodItem[] {
    if (query.mode === 'typo') return this.findTypo(query);
    if (query.mode === 'prefix') return this.findPrefix(query);
    return this.findWords(query);
  }

  private findPrefix(query: FindQuery): FoodItem[] {
    const db = this.store.current();
    if (db === null || query.wordGroups.length === 0) return [];
    const ftsQuery = prefixWordsFtsQuery(query.wordGroups);
    if (ftsQuery === null) return [];
    if (ensureVocab(db)) {
      const last = query.wordGroups.at(-1);
      const prefixes = new Set<string>();
      for (const term of last ?? []) {
        const words = wordsOf(normalizeText(term));
        const word = words.at(-1);
        if (word !== undefined && hasWordCharacter(word)) {
          prefixes.add(word);
          const simple = singular(word);
          if (simple !== word && hasWordCharacter(simple)) prefixes.add(simple);
        }
      }
      const check = db
        .prepare(
          `SELECT term FROM temp.name_words_vocab
           WHERE term GLOB ? AND length(term) > ? LIMIT 1`,
        )
        .pluck();
      let hasCompletion = false;
      for (const prefix of prefixes) {
        if (check.get(`${prefix}*`, prefix.length) !== undefined) {
          hasCompletion = true;
          break;
        }
      }
      if (!hasCompletion) return [];
    }

    const limit = Math.max(1, query.limit);
    const rowLimit = Math.max(limit * 4, 150);
    const queryText = normalizeText(query.text);
    const rows = db
      .prepare(
        `WITH hits AS MATERIALIZED (
           SELECT rowid FROM name_words WHERE name_words MATCH ?
         ),
         top AS MATERIALIZED (
           SELECT no.name_id AS name_id, no.food_key AS food_key,
             no.word_count AS word_count, no.source_position AS source_position,
             no.rank AS rank
           FROM hits h
           JOIN name_order no ON no.name_id = h.rowid
           JOIN foods f ON f.food_key = no.food_key
           WHERE f.blocked = 0
           ORDER BY no.word_count ASC,
             CASE WHEN f.brand IS NULL THEN 0 ELSE 1 END ASC,
             COALESCE(no.rank, ?) ASC,
             no.source_position ASC,
             no.food_key ASC
           LIMIT ?
         )
         SELECT f.id AS id, f.food_key AS food_key, f.name AS name,
           f.brand AS brand, f.rank AS rank, f.kcal AS kcal,
           f.protein_g AS protein_g, f.carbs_g AS carbs_g, f.fat_g AS fat_g,
           f.fibre_g AS fibre_g, f.sugar_g AS sugar_g, f.sodium_mg AS sodium_mg,
           f.micros_json AS micros_json, f.flags_json AS flags_json,
           f.blocked AS blocked, 0 AS fts_score,
           t.source_position AS source_position, t.word_count AS word_count
         FROM top t
         JOIN foods f ON f.food_key = t.food_key
         ORDER BY t.word_count ASC,
           COALESCE(t.rank, ?) ASC,
           t.source_position ASC,
           t.food_key ASC`,
      )
      .all(ftsQuery, RANK_FALLBACK, rowLimit, RANK_FALLBACK) as PrefixFoodRow[];

    const rowById = new Map<number, PrefixFoodRow>();
    for (const row of rows) {
      if (!rowById.has(row.id)) rowById.set(row.id, row);
    }
    if (rowById.size === 0) return [];

    const ids = [...rowById.keys()];
    const namesByFood = loadNames(db, ids);
    const dryMarker = hasDryMarker(queryText);
    const pending: Array<{
      row: PrefixFoodRow;
      exact: boolean;
      extraWords: number;
      brandTier: number;
      kcalKnown: boolean;
      dryDemoted: boolean;
      nameWords: number;
      nameLength: number;
      rank: number | null;
      score: number;
      sourcePosition: number;
      matchedWords: string[];
    }> = [];
    const matchedWordSet = new Set<string>();

    for (const [id, row] of rowById) {
      const names = orderedNames(row.name, namesByFood.get(id) ?? []);
      const brandNamed =
        row.brand !== null && brandMentionedInText(row.brand, queryText);
      let bestName: string | null = null;
      let bestExtra = Number.POSITIVE_INFINITY;
      let bestMatched: string[] = [];
      for (const name of names) {
        if (!prefixNameMatchesGroups(name, query.wordGroups)) continue;
        const extra = extraWordsForNames(
          [name],
          queryText,
          query.wordGroups,
          brandNamed ? row.brand : null,
          true,
        ).words.length;
        if (extra < bestExtra) {
          bestExtra = extra;
          bestName = name;
          bestMatched = prefixMatchedWords(name, query.wordGroups);
        }
      }
      if (bestName === null) continue;
      for (const word of bestMatched) matchedWordSet.add(word);
      pending.push({
        row,
        exact: isExactNameIn(names, queryText),
        extraWords: bestExtra,
        brandTier: brandNamed ? 2 : row.brand === null ? 1 : 0,
        kcalKnown: row.kcal !== null,
        dryDemoted:
          !dryMarker && parseFlags(row.flags_json).includes('dry_values'),
        nameWords: wordsOf(normalizeText(bestName)).length,
        nameLength: bestName.length,
        rank: row.rank,
        score: row.fts_score,
        sourcePosition: row.source_position,
        matchedWords: bestMatched,
      });
    }
    if (pending.length === 0) return [];

    const exactCounts = this.exactWordCountsFor(db, [...matchedWordSet]);
    const ranked: PrefixRankedFood[] = pending.map(item => {
      let matchedFrequency = 0;
      for (const word of item.matchedWords) {
        matchedFrequency = Math.max(
          matchedFrequency,
          exactCounts.get(normalizeText(word)) ?? 0,
        );
      }
      return {
        row: item.row,
        exact: item.exact,
        extraWords: item.extraWords,
        brandTier: item.brandTier,
        kcalKnown: item.kcalKnown,
        dryDemoted: item.dryDemoted,
        nameWords: item.nameWords,
        nameLength: item.nameLength,
        rank: item.rank,
        matchedFrequency,
        score: item.score,
        sourcePosition: item.sourcePosition,
      };
    });
    ranked.sort(comparePrefixRankedFood);

    const top = ranked.slice(0, limit);
    const topIds = top.map(item => item.row.id);
    const weights = loadWeights(db, topIds);
    const foods: FoodItem[] = [];
    for (const item of top) {
      foods.push(
        buildFood(
          item.row,
          namesByFood.get(item.row.id) ?? [item.row.name],
          weights.get(item.row.id) ?? [],
          item.sourcePosition,
        ),
      );
    }
    return foods;
  }

  private findWords(query: FindQuery): FoodItem[] {
    const db = this.store.current();
    if (db === null || query.wordGroups.length === 0) return [];
    const ftsQuery = wordsFtsQuery(query.wordGroups);
    if (ftsQuery === null) return [];

    const limit = Math.max(1, query.limit);
    const poolSize = Math.max(limit * 5, 50);
    const rowLimit = Math.max(poolSize * 4, 250);
    const queryText = normalizeText(query.text);
    const rows = db
      .prepare(
        `WITH exact AS MATERIALIZED (
           SELECT id FROM food_names WHERE norm = ?
         ),
         hits AS MATERIALIZED (
           SELECT rowid, bm25(name_words) AS score
           FROM name_words WHERE name_words MATCH ?
         ),
         top AS MATERIALIZED (
           SELECT no.name_id AS name_id, no.food_key AS food_key,
             no.word_count AS word_count, no.source_position AS source_position,
             no.rank AS rank, h.score AS fts_score,
             CASE WHEN no.name_id IN (SELECT id FROM exact) THEN 1 ELSE 0 END
               AS is_exact
           FROM hits h
           JOIN name_order no ON no.name_id = h.rowid
           ORDER BY is_exact DESC,
             no.word_count ASC,
             no.source_position ASC,
             CASE WHEN is_exact = 1 THEN COALESCE(no.rank, ?) ELSE 0 END ASC,
             h.score ASC,
             COALESCE(no.rank, ?) ASC,
             no.food_key ASC
           LIMIT ?
         )
         SELECT f.id AS id, f.food_key AS food_key, f.name AS name,
           f.brand AS brand, f.kcal AS kcal, f.flags_json AS flags_json,
           t.fts_score AS fts_score, t.source_position AS source_position,
           t.rank AS rank
         FROM top t
         JOIN foods f ON f.food_key = t.food_key
         WHERE f.blocked = 0
         ORDER BY t.is_exact DESC,
           t.word_count ASC,
           t.source_position ASC,
           CASE WHEN t.is_exact = 1 THEN COALESCE(t.rank, ?) ELSE 0 END ASC,
           t.fts_score ASC,
           COALESCE(t.rank, ?) ASC,
           t.food_key ASC`,
      )
      .all(
        queryText,
        ftsQuery,
        RANK_FALLBACK,
        RANK_FALLBACK,
        rowLimit,
        RANK_FALLBACK,
        RANK_FALLBACK,
      ) as WordCandidateRow[];

    const candidateById = new Map<number, WordCandidateRow>();
    const nameMatchedIds = new Set<number>();
    for (const row of rows) {
      if (candidateById.has(row.id)) continue;
      candidateById.set(row.id, row);
      nameMatchedIds.add(row.id);
    }

    for (const row of this.brandCandidateRows(db, queryText)) {
      if (candidateById.has(row.id)) continue;
      candidateById.set(row.id, row);
    }
    if (candidateById.size === 0) return [];

    const ids = [...candidateById.keys()];
    const namesByFood = loadNames(db, ids);
    const dryMarker = hasDryMarker(queryText);
    const scored: RankedFood[] = [];
    for (const [id, row] of candidateById) {
      const names = orderedNames(row.name, namesByFood.get(id) ?? []);
      if (!nameMatchedIds.has(id)) {
        const brandWords = row.brand === null ? [] : brandWordForms(row.brand);
        if (!namesMatchAllGroups(names, query.wordGroups, brandWords)) {
          continue;
        }
      }
      const brandNamed =
        row.brand !== null && brandMentionedInText(row.brand, queryText);
      const extra = extraWordsForNames(
        names,
        queryText,
        query.wordGroups,
        brandNamed ? row.brand : null,
      );
      scored.push({
        id,
        foodKey: row.food_key,
        exact: isExactNameIn(names, queryText),
        nameCount: names.length,
        extraWords: extra.words.length,
        brandTier: brandNamed ? 2 : row.brand === null ? 1 : 0,
        kcalKnown: row.kcal !== null,
        dryDemoted:
          !dryMarker && parseFlags(row.flags_json).includes('dry_values'),
        score: row.fts_score,
        rank: row.rank,
        sourcePosition: row.source_position,
      });
    }
    scored.sort(compareRankedFood);

    const top = scored.slice(0, limit);
    const topIds = top.map(item => item.id);
    const fullById = loadFoodRowsById(db, topIds);
    const weights = loadWeights(db, topIds);
    const foods: FoodItem[] = [];
    for (const item of top) {
      const full = fullById.get(item.id);
      if (full === undefined) continue;
      foods.push(
        buildFood(
          full,
          namesByFood.get(item.id) ?? [full.name],
          weights.get(item.id) ?? [],
          item.sourcePosition,
        ),
      );
    }
    return foods;
  }

  private brandIndex(db: Database.Database): BrandIndex {
    const cached = this.brandIndexes.get(db);
    if (cached !== undefined) return cached;
    const rows = db
      .prepare(
        `SELECT brand, GROUP_CONCAT(id) AS ids FROM foods
         WHERE brand IS NOT NULL AND blocked = 0 GROUP BY brand`,
      )
      .all() as Array<{readonly brand: string; readonly ids: string}>;
    const grouped = new Map<string, {tokens: string[]; ids: number[]}>();
    for (const row of rows) {
      const tokens = brandWordsOf(row.brand);
      if (tokens.length === 0) continue;
      const key = tokens.join(' ');
      const ids = row.ids
        .split(',')
        .map(value => Number(value))
        .filter(value => Number.isFinite(value));
      const entry = grouped.get(key);
      if (entry === undefined) {
        grouped.set(key, {tokens, ids});
      } else {
        entry.ids.push(...ids);
      }
    }
    const byToken = new Map<string, BrandEntry[]>();
    const byTokenPrefix = new Map<string, BrandEntry[]>();
    const byCompact = new Map<string, BrandEntry[]>();
    const byCompactTrigram = new Map<string, BrandEntry[]>();
    const push = (
      map: Map<string, BrandEntry[]>,
      key: string,
      entry: BrandEntry,
    ): void => {
      const list = map.get(key) ?? [];
      list.push(entry);
      map.set(key, list);
    };
    for (const value of grouped.values()) {
      const compact = value.tokens.join('');
      const entry: BrandEntry = {
        tokens: value.tokens,
        compact,
        ids: value.ids,
      };
      for (const token of entry.tokens) {
        push(byToken, token, entry);
        if (token.length >= 4) {
          for (let length = 4; length <= token.length; length++) {
            push(byTokenPrefix, token.slice(0, length), entry);
          }
        }
      }
      if (compact.length >= 3) {
        push(byCompact, compact, entry);
        const seen = new Set<string>();
        for (let index = 0; index + 3 <= compact.length; index++) {
          const gram = compact.slice(index, index + 3);
          if (seen.has(gram)) continue;
          seen.add(gram);
          push(byCompactTrigram, gram, entry);
        }
      }
    }
    const index: BrandIndex = {
      byToken,
      byTokenPrefix,
      byCompact,
      byCompactTrigram,
      size: byCompact.size,
    };
    this.brandIndexes.set(db, index);
    return index;
  }

  private brandCandidateRows(
    db: Database.Database,
    queryText: string,
  ): WordCandidateRow[] {
    const index = this.brandIndex(db);
    if (index.size === 0) return [];
    const queryWords = singularWords(queryText);
    if (queryWords.length === 0) return [];
    const queryCompact = queryWords.join('');
    const ids = new Set<number>();
    const addEntries = (entries: readonly BrandEntry[] | undefined): void => {
      if (entries === undefined) return;
      for (const entry of entries) {
        for (const id of entry.ids) ids.add(id);
      }
    };
    for (const word of queryWords) {
      addEntries(index.byToken.get(word));
      if (word.length >= 4) {
        addEntries(index.byTokenPrefix.get(word));
        for (let length = 4; length <= word.length; length++) {
          addEntries(index.byToken.get(word.slice(0, length)));
        }
      }
    }
    if (queryCompact.length >= 3) {
      for (let start = 0; start + 3 <= queryCompact.length; start++) {
        for (let end = start + 3; end <= queryCompact.length; end++) {
          addEntries(index.byCompact.get(queryCompact.slice(start, end)));
        }
      }
      const gram = queryCompact.slice(0, 3);
      for (const entry of index.byCompactTrigram.get(gram) ?? []) {
        if (entry.compact.includes(queryCompact)) {
          for (const id of entry.ids) ids.add(id);
        }
      }
    }
    if (ids.size === 0) return [];
    const rows: WordCandidateRow[] = [];
    const allIds = [...ids];
    for (let start = 0; start < allIds.length; start += BRAND_ROW_CHUNK) {
      const chunk = allIds.slice(start, start + BRAND_ROW_CHUNK);
      const placeholders = chunk.map(() => '?').join(',');
      const chunkRows = db
        .prepare(
          `SELECT f.id AS id, f.food_key AS food_key, f.name AS name,
             f.brand AS brand, f.kcal AS kcal, f.flags_json AS flags_json,
             f.rank AS rank
           FROM foods f
           WHERE f.id IN (${placeholders}) AND f.blocked = 0`,
        )
        .all(...chunk) as Array<
        Omit<WordCandidateRow, 'fts_score' | 'source_position'>
      >;
      for (const row of chunkRows) {
        rows.push({
          ...row,
          fts_score: 0,
          source_position: this.sourcePositionFor(db, row.food_key),
        });
      }
    }
    return rows;
  }

  private trigramRows(
    db: Database.Database,
    ftsQuery: string,
    rowLimit: number,
  ): TypoFoodRow[] {
    return db
      .prepare(
        `WITH hits AS MATERIALIZED (
           SELECT rowid, bm25(name_trigrams) AS score
           FROM name_trigrams WHERE name_trigrams MATCH ?
         ),
         top AS MATERIALIZED (
           SELECT no.name_id AS name_id, no.food_key AS food_key,
             no.source_position AS source_position, no.rank AS rank,
             h.score AS fts_score
           FROM hits h
           JOIN name_order no ON no.name_id = h.rowid
           ORDER BY h.score ASC,
             no.source_position ASC,
             COALESCE(no.rank, ?) ASC,
             no.food_key ASC
           LIMIT ?
         )
         SELECT f.id AS id, f.food_key AS food_key, f.name AS name,
           f.brand AS brand, t.fts_score AS fts_score,
           t.source_position AS source_position, t.rank AS rank,
           fn.name AS matched_name
         FROM top t
         JOIN foods f ON f.food_key = t.food_key
         JOIN food_names fn ON fn.id = t.name_id
         WHERE f.blocked = 0
         ORDER BY t.fts_score ASC,
           t.source_position ASC,
           COALESCE(t.rank, ?) ASC,
           t.food_key ASC`,
      )
      .all(ftsQuery, RANK_FALLBACK, rowLimit, RANK_FALLBACK) as TypoFoodRow[];
  }

  private rarestTrigramQuery(
    db: Database.Database,
    groups: TypoLetterGroups,
  ): string | null {
    if (groups.all.length === 0) return null;
    const countStatement = db
      .prepare('SELECT count(*) FROM name_trigrams WHERE name_trigrams MATCH ?')
      .pluck();
    let counts = this.trigramCounts.get(db);
    if (counts === undefined) {
      counts = new Map<string, number>();
      this.trigramCounts.set(db, counts);
    }
    const countOf = (group: string): number => {
      const cached = counts.get(group);
      if (cached !== undefined) return cached;
      const value = Number(countStatement.get(quoteFts(group)) ?? 0);
      counts.set(group, value);
      return value;
    };
    const scored = groups.all.map(group => ({group, count: countOf(group)}));
    scored.sort((left, right) => left.count - right.count);
    const chosen: string[] = [];
    const add = (group: string): void => {
      if (!chosen.includes(group)) chosen.push(group);
    };
    for (const wordGroups of groups.perWord) {
      const best = wordGroups
        .map(group => ({group, count: countOf(group)}))
        .sort((left, right) => left.count - right.count)
        .find(item => item.count > 0);
      if (best !== undefined) add(best.group);
    }
    for (const item of scored) {
      if (chosen.length >= MAX_RARE_TRIGRAMS) break;
      if (item.count > 0) add(item.group);
    }
    for (const item of scored) {
      if (chosen.length >= MAX_RARE_TRIGRAMS) break;
      add(item.group);
    }
    return chosen
      .slice(0, MAX_RARE_TRIGRAMS)
      .map(group => quoteFts(group))
      .join(' OR ');
  }

  private addTypoRows(
    target: Map<number, TypoFoodRow>,
    rows: readonly TypoFoodRow[],
  ): void {
    for (const row of rows) {
      const previous = target.get(row.id);
      if (previous === undefined || row.fts_score < previous.fts_score) {
        target.set(row.id, row);
      }
    }
  }

  private dropOneTrigramRows(
    db: Database.Database,
    perWord: readonly (readonly string[])[],
    rowLimit: number,
  ): TypoFoodRow[] {
    const combined = new Map<number, TypoFoodRow>();
    for (let skip = 0; skip < perWord.length; skip++) {
      const remaining = [...perWord.slice(0, skip), ...perWord.slice(skip + 1)];
      const query = tightTrigramQuery(remaining);
      if (query === null) continue;
      this.addTypoRows(combined, this.trigramRows(db, query, rowLimit));
    }
    return [...combined.values()]
      .sort(
        (left, right) =>
          left.fts_score - right.fts_score ||
          (left.id === right.id ? 0 : left.id < right.id ? -1 : 1),
      )
      .slice(0, rowLimit);
  }

  private findTypo(query: FindQuery): FoodItem[] {
    const db = this.store.current();
    if (db === null) return [];
    const queryText = normalizeText(query.text);
    const groups = typoLetterGroups(queryText);
    if (groups.all.length === 0) return [];

    const limit = Math.max(1, query.limit);
    const poolSize =
      groups.all.length <= 6
        ? Math.max(limit * 20, 500)
        : Math.max(limit * 10, 100);
    if (groups.all.length <= ALL_GROUPS_TYPO_LIMIT) {
      const ftsQuery = groups.all.map(quoteFts).join(' OR ');
      const rawLimit = Math.max(poolSize * 2, 400);
      const rows = uniqueTypoRows(
        this.trigramRows(db, ftsQuery, rawLimit),
        poolSize,
      );
      const ranked = this.rankTypoRows(db, rows, queryText, limit);
      if (ranked.length > 0) return ranked;
    }

    const rowLimit = Math.max(limit * 16, 400);
    if (groups.perWord.length >= 2) {
      const tight = tightTrigramQuery(groups.perWord);
      if (tight !== null) {
        const tightRows = uniqueTypoRows(
          this.trigramRows(db, tight, rowLimit),
          rowLimit,
        );
        const tightRanked = this.rankTypoRows(db, tightRows, queryText, limit);
        if (tightRanked.length > 0) return tightRanked;
      }
      const dropped = this.dropOneTrigramRows(
        db,
        groups.perWord,
        Math.min(rowLimit, 200),
      );
      const droppedRanked = this.rankTypoRows(db, dropped, queryText, limit);
      if (droppedRanked.length > 0) return droppedRanked;
    }
    const rare = this.rarestTrigramQuery(db, groups);
    if (rare === null) return [];
    const rareRows = uniqueTypoRows(
      this.trigramRows(db, rare, rowLimit),
      rowLimit,
    );
    return this.rankTypoRows(db, rareRows, queryText, limit);
  }

  private rankTypoRows(
    db: Database.Database,
    rows: readonly TypoFoodRow[],
    queryText: string,
    limit: number,
  ): FoodItem[] {
    if (rows.length === 0) return [];
    const namesByFood = loadNames(
      db,
      rows.map(row => row.id),
    );
    const ranked: TypoRankedFood[] = [];
    for (const row of rows) {
      const score = bestSimilarity(
        queryText,
        row.matched_name,
        row.name,
        row.brand,
      );
      if (score < MIN_SIMILARITY) continue;
      const names = namesByFood.get(row.id) ?? [row.name];
      ranked.push({
        row,
        exact: isExactNameIn(names, queryText),
        similarity: score,
      });
    }
    ranked.sort((left, right) => {
      if (left.exact !== right.exact) return left.exact ? -1 : 1;
      if (left.similarity !== right.similarity) {
        return right.similarity - left.similarity;
      }
      const leftRow = left.row;
      const rightRow = right.row;
      if (leftRow.source_position !== rightRow.source_position) {
        return leftRow.source_position - rightRow.source_position;
      }
      if (leftRow.fts_score !== rightRow.fts_score) {
        return leftRow.fts_score - rightRow.fts_score;
      }
      const rank = compareSameSourceRank(
        leftRow.source_position,
        leftRow.rank,
        rightRow.source_position,
        rightRow.rank,
      );
      if (rank !== 0) return rank;
      if (leftRow.food_key === rightRow.food_key) return 0;
      return leftRow.food_key < rightRow.food_key ? -1 : 1;
    });

    const top = ranked.slice(0, limit);
    const ids = top.map(item => item.row.id);
    const fullById = loadFoodRowsById(db, ids);
    const weights = loadWeights(db, ids);
    const foods: FoodItem[] = [];
    for (const item of top) {
      const full = fullById.get(item.row.id);
      if (full === undefined) continue;
      foods.push(
        buildFood(
          full,
          namesByFood.get(full.id) ?? [full.name],
          weights.get(full.id) ?? [],
          item.row.source_position,
        ),
      );
    }
    return foods;
  }
}
