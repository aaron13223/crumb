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

interface BrandEntry {
  readonly tokens: readonly string[];
  readonly ids: readonly number[];
}

interface BrandIndex {
  readonly entries: readonly BrandEntry[];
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

  find(query: FindQuery): FoodItem[] {
    if (query.mode === 'typo') return this.findTypo(query);
    return this.findWords(query);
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
        'SELECT id, brand FROM foods WHERE brand IS NOT NULL AND blocked = 0',
      )
      .all() as Array<{readonly id: number; readonly brand: string}>;
    const byKey = new Map<string, {tokens: string[]; ids: number[]}>();
    for (const row of rows) {
      const tokens = brandWordsOf(row.brand);
      if (tokens.length === 0) continue;
      const key = tokens.join(' ');
      const entry = byKey.get(key);
      if (entry === undefined) {
        byKey.set(key, {tokens, ids: [row.id]});
      } else {
        entry.ids.push(row.id);
      }
    }
    const index: BrandIndex = {entries: [...byKey.values()]};
    this.brandIndexes.set(db, index);
    return index;
  }

  private brandCandidateRows(
    db: Database.Database,
    queryText: string,
  ): WordCandidateRow[] {
    const index = this.brandIndex(db);
    if (index.entries.length === 0) return [];
    const queryWords = singularWords(queryText);
    const queryCompact = queryWords.join('');
    const ids = new Set<number>();
    for (const entry of index.entries) {
      const compact = entry.tokens.join('');
      const tokenHit = entry.tokens.some(token =>
        queryWords.some(
          word =>
            word === token ||
            (Math.min(word.length, token.length) >= 4 &&
              (word.startsWith(token) || token.startsWith(word))),
        ),
      );
      const compactHit =
        compact.length >= 3 &&
        (queryCompact.includes(compact) ||
          (queryCompact.length >= 3 && compact.includes(queryCompact)));
      if (!tokenHit && !compactHit) continue;
      for (const id of entry.ids) ids.add(id);
    }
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
