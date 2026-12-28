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
  extraWordsForFood,
  foodMatchesAllGroups,
  hasDryMarker,
  isExactName,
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

interface FtsFoodRow extends FoodRow {
  readonly fts_score: number;
}

interface TypoFoodRow extends FtsFoodRow {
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
  readonly food: FoodItem;
  readonly exact: boolean;
  readonly extraWords: number;
  readonly brandTier: number;
  readonly kcalKnown: boolean;
  readonly dryDemoted: boolean;
  readonly score: number;
  readonly rank: number | null;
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
  readonly food: FoodItem;
  readonly exact: boolean;
  readonly similarity: number;
  readonly score: number;
  readonly rank: number | null;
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
  rememberRank(food, row.rank);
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
  if (left.exact && right.exact) {
    const leftRank = left.rank ?? RANK_FALLBACK;
    const rightRank = right.rank ?? RANK_FALLBACK;
    if (leftRank !== rightRank) return leftRank - rightRank;
  }
  if (left.score !== right.score) return left.score - right.score;
  const leftRank = left.rank ?? RANK_FALLBACK;
  const rightRank = right.rank ?? RANK_FALLBACK;
  if (leftRank !== rightRank) return leftRank - rightRank;
  if (left.food.food_key === right.food.food_key) return 0;
  return left.food.food_key < right.food.food_key ? -1 : 1;
}

function loadNamesAndWeights(
  db: Database.Database,
  foodIds: readonly number[],
): {names: Map<number, string[]>; weights: Map<number, ServingWeight[]>} {
  const names = new Map<number, string[]>();
  const weights = new Map<number, ServingWeight[]>();
  if (foodIds.length === 0) return {names, weights};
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
  return {names, weights};
}

function bestSimilarity(
  food: FoodItem,
  query: string,
  matchedName: string,
): number {
  let best = 0;
  for (const name of [matchedName, food.name]) {
    best = Math.max(best, similarity(query, normalizeText(name)));
    if (food.brand !== null) {
      best = Math.max(
        best,
        similarity(query, normalizeText(`${food.brand} ${name}`)),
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

  constructor(store: CatalogStore) {
    this.store = store;
  }

  get(foodKey: string): FoodItem | null {
    if (!isCatalogKey(foodKey)) return null;
    const db = this.store.current();
    if (db === null) return null;
    const row = db
      .prepare(`SELECT ${FOOD_COLUMNS} FROM foods f WHERE f.food_key = ?`)
      .get(foodKey) as FoodRow | undefined;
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
    return buildFood(row, nameRows, weightRows);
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
        `WITH hits AS MATERIALIZED (
           SELECT rowid, bm25(name_words) AS score
           FROM name_words WHERE name_words MATCH ?
         )
         SELECT ${FOOD_COLUMNS}, h.score AS fts_score
         FROM hits h
         JOIN food_names fn ON fn.id = h.rowid
         JOIN foods f ON f.id = fn.food_id
         WHERE f.blocked = 0
         ORDER BY CASE WHEN fn.norm = ? THEN 1 ELSE 0 END DESC,
           (length(fn.norm) - length(replace(fn.norm, ' ', '')) + 1) ASC,
           CASE WHEN fn.norm = ? THEN COALESCE(f.rank, ?) ELSE 0 END ASC,
           h.score ASC, COALESCE(f.rank, ?) ASC, f.food_key ASC
         LIMIT ?`,
      )
      .all(
        ftsQuery,
        queryText,
        queryText,
        RANK_FALLBACK,
        RANK_FALLBACK,
        rowLimit,
      ) as FtsFoodRow[];

    const rowById = new Map<number, FoodRow>();
    const scoreById = new Map<number, number>();
    const nameMatchedIds = new Set<number>();
    for (const row of rows) {
      if (rowById.has(row.id)) continue;
      rowById.set(row.id, row);
      scoreById.set(row.id, row.fts_score);
      nameMatchedIds.add(row.id);
    }

    for (const row of this.brandCandidateRows(db, queryText)) {
      if (rowById.has(row.id)) continue;
      rowById.set(row.id, row);
      scoreById.set(row.id, 0);
    }
    if (rowById.size === 0) return [];

    const {names, weights} = loadNamesAndWeights(db, [...rowById.keys()]);
    const dryMarker = hasDryMarker(queryText);
    const scored: RankedFood[] = [];
    for (const [id, row] of rowById) {
      const food = buildFood(row, names.get(id) ?? [], weights.get(id) ?? []);
      if (!nameMatchedIds.has(id)) {
        const brandWords =
          food.brand === null ? [] : brandWordForms(food.brand);
        if (!foodMatchesAllGroups(food, query.wordGroups, brandWords)) {
          continue;
        }
      }
      const brandNamed =
        food.brand !== null && brandMentionedInText(food.brand, queryText);
      const extra = extraWordsForFood(
        food,
        queryText,
        query.wordGroups,
        brandNamed ? food.brand : null,
      );
      scored.push({
        food,
        exact: isExactName(food, queryText),
        extraWords: extra.words.length,
        brandTier: brandNamed ? 2 : food.brand === null ? 1 : 0,
        kcalKnown: food.nutrients.kcal !== null,
        dryDemoted: !dryMarker && food.flags.includes('dry_values'),
        score: scoreById.get(id) ?? 0,
        rank: row.rank,
      });
    }
    scored.sort(compareRankedFood);
    return scored.slice(0, limit).map(item => item.food);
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
  ): FoodRow[] {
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
    const rows: FoodRow[] = [];
    const allIds = [...ids];
    for (let start = 0; start < allIds.length; start += BRAND_ROW_CHUNK) {
      const chunk = allIds.slice(start, start + BRAND_ROW_CHUNK);
      const placeholders = chunk.map(() => '?').join(',');
      rows.push(
        ...(db
          .prepare(
            `SELECT ${FOOD_COLUMNS} FROM foods f
             WHERE f.id IN (${placeholders}) AND f.blocked = 0`,
          )
          .all(...chunk) as FoodRow[]),
      );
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
         )
         SELECT ${FOOD_COLUMNS}, h.score AS fts_score, fn.name AS matched_name
         FROM hits h
         JOIN food_names fn ON fn.id = h.rowid
         JOIN foods f ON f.id = fn.food_id
         WHERE f.blocked = 0
         ORDER BY h.score ASC, COALESCE(f.rank, ?) ASC, f.food_key ASC
         LIMIT ?`,
      )
      .all(ftsQuery, RANK_FALLBACK, rowLimit) as TypoFoodRow[];
  }

  private rarestTrigramQuery(
    db: Database.Database,
    groups: TypoLetterGroups,
  ): string | null {
    if (groups.all.length === 0) return null;
    const countStatement = db
      .prepare('SELECT count(*) FROM name_trigrams WHERE name_trigrams MATCH ?')
      .pluck();
    const countOf = (group: string): number =>
      Number(countStatement.get(quoteFts(group)) ?? 0);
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
      const ranked = this.rankTypoRows(db, rows, queryText);
      if (ranked.length > 0) {
        return ranked.slice(0, limit).map(item => item.food);
      }
    }

    const rowLimit = Math.max(limit * 16, 400);
    if (groups.perWord.length >= 2) {
      const tight = tightTrigramQuery(groups.perWord);
      if (tight !== null) {
        const tightRows = uniqueTypoRows(
          this.trigramRows(db, tight, rowLimit),
          rowLimit,
        );
        const tightRanked = this.rankTypoRows(db, tightRows, queryText);
        if (tightRanked.length > 0) {
          return tightRanked.slice(0, limit).map(item => item.food);
        }
      }
      const dropped = this.dropOneTrigramRows(
        db,
        groups.perWord,
        Math.min(rowLimit, 200),
      );
      const droppedRanked = this.rankTypoRows(db, dropped, queryText);
      if (droppedRanked.length > 0) {
        return droppedRanked.slice(0, limit).map(item => item.food);
      }
    }
    const rare = this.rarestTrigramQuery(db, groups);
    if (rare === null) return [];
    const rareRows = uniqueTypoRows(
      this.trigramRows(db, rare, rowLimit),
      rowLimit,
    );
    return this.rankTypoRows(db, rareRows, queryText)
      .slice(0, limit)
      .map(item => item.food);
  }

  private rankTypoRows(
    db: Database.Database,
    rows: readonly TypoFoodRow[],
    queryText: string,
  ): TypoRankedFood[] {
    if (rows.length === 0) return [];
    const {names, weights} = loadNamesAndWeights(
      db,
      rows.map(row => row.id),
    );
    const ranked: TypoRankedFood[] = [];
    for (const row of rows) {
      const food = buildFood(
        row,
        names.get(row.id) ?? [],
        weights.get(row.id) ?? [],
      );
      const score = bestSimilarity(food, queryText, row.matched_name);
      if (score < MIN_SIMILARITY) continue;
      ranked.push({
        food,
        exact: isExactName(food, queryText),
        similarity: score,
        score: row.fts_score,
        rank: row.rank,
      });
    }
    ranked.sort((left, right) => {
      if (left.exact !== right.exact) return left.exact ? -1 : 1;
      if (left.similarity !== right.similarity) {
        return right.similarity - left.similarity;
      }
      if (left.score !== right.score) return left.score - right.score;
      const leftRank = left.rank ?? RANK_FALLBACK;
      const rightRank = right.rank ?? RANK_FALLBACK;
      if (leftRank !== rightRank) return leftRank - rightRank;
      if (left.food.food_key === right.food.food_key) return 0;
      return left.food.food_key < right.food.food_key ? -1 : 1;
    });
    return ranked;
  }
}
