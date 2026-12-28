/** @fileoverview Searches every food source and decides whether the first match is sure. */
import type {FoodKind} from '../../schemas/common.ts';
import type {
  FoodCandidate,
  FoodItem,
  Portion,
  SearchFoodInput,
  SearchFoodOutput,
} from '../../schemas/foods.ts';
import type {
  FindQuery,
  FoodProvider,
  LearnedNames,
  PortionService,
  Replacements,
  SearchService,
  Synonyms,
} from '../contracts/food_lookup.ts';
import {nutrientsForPortion} from '../nutrition/nutrients.ts';
import {normalizeText, wordsOf} from '../text/normalize.ts';
import type {CatalogRankInfo} from './catalog_rank.ts';
import {rankOf} from './catalog_rank.ts';
import type {EatenBefore, EatenHistory} from './eaten_before.ts';
import {sureRule} from './sure_rule.ts';
import {hasDryMarker, isExactName} from './word_match.ts';

/** The parts of core that the search service uses. */
export interface FoodSearchOptions {
  readonly providers: readonly FoodProvider[];
  readonly portions: PortionService;
  readonly synonyms: Synonyms;
  readonly learned: LearnedNames;
  readonly eatenBefore: EatenBefore;
  readonly replacements: Replacements;
}

/** Rivals to compare for "one clear winner", also when few are returned. */
const MIN_POOL = 25;

interface FoundFood {
  readonly food: FoodItem;
  readonly match: FoodCandidate['match'];
  readonly sourceIndex: number;
  readonly providerOrder: number;
  readonly learned: boolean;
  readonly replacementBlocked: boolean;
}

interface CandidateRow {
  readonly candidate: FoodCandidate;
  readonly sourceIndex: number;
  readonly providerOrder: number;
  readonly eaten: EatenHistory | null;
  readonly learned: boolean;
  readonly exact: boolean;
  readonly catalogRank: CatalogRankInfo | undefined;
  readonly replacementBlocked: boolean;
}

function compareLastEaten(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left < right ? 1 : -1;
}

function compareRows(left: CandidateRow, right: CandidateRow): number {
  if (left.learned !== right.learned) return left.learned ? -1 : 1;
  if (left.exact !== right.exact) return left.exact ? -1 : 1;
  const leftEaten = left.eaten !== null;
  const rightEaten = right.eaten !== null;
  if (leftEaten !== rightEaten) return leftEaten ? -1 : 1;
  if (left.sourceIndex !== right.sourceIndex) {
    return left.sourceIndex - right.sourceIndex;
  }
  const leftUses = left.eaten?.uses ?? 0;
  const rightUses = right.eaten?.uses ?? 0;
  if (leftUses !== rightUses) return rightUses - leftUses;
  const last = compareLastEaten(
    left.eaten?.last_eaten_at ?? null,
    right.eaten?.last_eaten_at ?? null,
  );
  if (last !== 0) return last;
  if (left.providerOrder !== right.providerOrder) {
    return left.providerOrder - right.providerOrder;
  }
  if (left.candidate.food.food_key === right.candidate.food.food_key) {
    return 0;
  }
  return left.candidate.food.food_key < right.candidate.food.food_key ? -1 : 1;
}

function warningsFor(
  food: FoodItem,
  portion: Portion,
  nutrients: FoodCandidate['nutrients'],
  match: FoodCandidate['match'],
): string[] {
  const warnings: string[] = [];
  if (food.nutrients.kcal === null) {
    warnings.push('kcal is not known');
  } else if (portion.known && nutrients.kcal === null) {
    warnings.push('the kcal for this portion is not known');
  }
  if (!portion.known) warnings.push('the portion is not known');
  if (food.estimate) warnings.push('the values are an estimate');
  for (const flag of food.flags) warnings.push(`the food is marked: ${flag}`);
  if (match === 'typo') warnings.push('this is a typo match');
  return warnings;
}

/** Searches all providers in their given order and applies the sure rule. */
export class FoodSearchService implements SearchService {
  private readonly providers: readonly FoodProvider[];
  private readonly portions: PortionService;
  private readonly synonyms: Synonyms;
  private readonly learned: LearnedNames;
  private readonly eatenBefore: EatenBefore;
  private readonly replacements: Replacements;

  constructor(options: FoodSearchOptions) {
    this.providers = options.providers;
    this.portions = options.portions;
    this.synonyms = options.synonyms;
    this.learned = options.learned;
    this.eatenBefore = options.eatenBefore;
    this.replacements = options.replacements;
  }

  search(input: SearchFoodInput): SearchFoodOutput {
    const normalized = normalizeText(input.query);
    const limit = Number.isFinite(input.limit) ? Math.max(1, input.limit) : 5;
    const pool = Math.max(limit, MIN_POOL);
    const kinds =
      input.kinds === undefined ? null : new Set<FoodKind>(input.kinds);
    const usableProviders = this.providers
      .map((provider, sourceIndex) => ({provider, sourceIndex}))
      .filter(
        ({provider}) =>
          kinds === null || provider.kinds.some(kind => kinds.has(kind)),
      );

    let wordGroups = normalized === '' ? [] : this.synonyms.groups(normalized);
    if (normalized !== '' && wordGroups.length === 0) {
      wordGroups = wordsOf(normalized).map(word => [word]);
    }

    const learnedRecord =
      normalized === '' ? null : this.learned.get(normalized);
    const learnedFound =
      learnedRecord === null
        ? null
        : this.lookupLearned(learnedRecord.food_key, usableProviders, kinds);

    let amount = input.amount;
    let unit = input.unit;
    // Only together: "2 bars" must not become 2 of a unit learned as grams.
    // Only when corrected: one log of 2 does not make 2 the usual amount.
    if (
      amount === undefined &&
      unit === undefined &&
      learnedFound !== null &&
      learnedRecord?.corrected === true
    ) {
      amount = learnedRecord.amount ?? undefined;
      unit = learnedRecord.unit ?? undefined;
    }

    let found = this.collectWords(
      usableProviders,
      normalized,
      wordGroups,
      pool,
      kinds,
    );
    if (found.length === 0 && normalized !== '') {
      found = this.collectTypo(
        usableProviders,
        normalized,
        wordGroups,
        pool,
        kinds,
      );
    }

    const byKey = new Map<string, FoundFood>();
    for (const item of found) {
      const known = byKey.get(item.food.food_key);
      if (known === undefined) {
        byKey.set(item.food.food_key, item);
      } else if (known.match !== 'exact' && item.match === 'exact') {
        // The catalog food that it replaces has the exact name.
        byKey.set(item.food.food_key, {...known, match: 'exact'});
      }
    }

    if (learnedFound !== null && learnedRecord !== null) {
      byKey.delete(learnedFound.food.food_key);
      byKey.set(learnedFound.food.food_key, {
        food: learnedFound.food,
        match: 'learned',
        sourceIndex: learnedFound.sourceIndex,
        providerOrder: -1,
        learned: true,
        replacementBlocked: learnedFound.replacementBlocked,
      });
    }

    const rows: CandidateRow[] = [];
    for (const item of byKey.values()) {
      const food = item.food;
      const portion = this.portions.resolve({
        food,
        words: input.query,
        ...(amount === undefined ? {} : {amount}),
        ...(unit === undefined ? {} : {unit}),
      });
      const nutrients = nutrientsForPortion(food, portion);
      const candidate: FoodCandidate = {
        food,
        match: item.match,
        portion,
        nutrients,
        warnings: warningsFor(food, portion, nutrients, item.match),
      };
      const dryDemoted =
        !hasDryMarker(normalized) && food.flags.includes('dry_values');
      const exact =
        !dryDemoted &&
        (item.match === 'exact' ||
          (item.match === 'words' && isExactName(food, normalized)));
      const eaten = this.eatenBefore.get(
        this.replacements.keysOf(food.food_key),
      );
      rows.push({
        candidate,
        sourceIndex: item.sourceIndex,
        providerOrder: item.providerOrder,
        eaten: eaten !== null && eaten.uses > 0 ? eaten : null,
        learned: item.learned,
        exact,
        catalogRank: rankOf(food),
        replacementBlocked: item.replacementBlocked,
      });
    }

    rows.sort(compareRows);
    const top = rows[0];
    const notSureBecause =
      top === undefined
        ? ['No food matched that search.']
        : sureRule({
            query: normalized,
            synonyms: this.synonyms,
            candidate: top.candidate,
            peers: rows.map(row => row.candidate),
            learned: top.learned ? learnedRecord : null,
            candidateRank: top.catalogRank,
            peerRanks: rows.map(row => row.catalogRank),
            replacedByOwn: top.replacementBlocked,
          });
    return {
      query: input.query,
      sure: notSureBecause.length === 0,
      not_sure_because: notSureBecause,
      candidates: rows.slice(0, limit).map(row => row.candidate),
    };
  }

  private lookupLearned(
    foodKey: string,
    providers: readonly {provider: FoodProvider; sourceIndex: number}[],
    kinds: ReadonlySet<FoodKind> | null,
  ): {
    food: FoodItem;
    sourceIndex: number;
    replacementBlocked: boolean;
  } | null {
    const replacementKey = this.replacements.ownKeyFor(foodKey);
    if (replacementKey !== null) {
      const own = this.lookupOwn(replacementKey, providers, kinds);
      if (own !== null) {
        return {
          food: own.food,
          sourceIndex: own.sourceIndex,
          replacementBlocked: false,
        };
      }
    }
    for (const {provider, sourceIndex} of providers) {
      const food = provider.get(foodKey);
      if (food === null) continue;
      if (food.flags.includes('deleted') || food.flags.includes('blocked')) {
        return null;
      }
      if (kinds !== null && !kinds.has(food.kind)) return null;
      if (food.kind === 'catalog') {
        const ownKey = this.replacements.ownKeyFor(food.food_key);
        if (ownKey !== null) {
          if (kinds !== null && !kinds.has('own')) {
            return {food, sourceIndex, replacementBlocked: true};
          }
          const own = this.lookupOwn(ownKey, providers, kinds);
          if (own !== null) {
            return {
              food: own.food,
              sourceIndex: own.sourceIndex,
              replacementBlocked: false,
            };
          }
        }
      }
      return {food, sourceIndex, replacementBlocked: false};
    }
    return null;
  }

  private lookupOwn(
    ownKey: string,
    providers: readonly {provider: FoodProvider; sourceIndex: number}[],
    kinds: ReadonlySet<FoodKind> | null,
  ): {food: FoodItem; sourceIndex: number} | null {
    if (kinds !== null && !kinds.has('own')) return null;
    for (const {provider, sourceIndex} of providers) {
      if (!provider.kinds.includes('own')) continue;
      const food = provider.get(ownKey);
      if (food === null || food.kind !== 'own') return null;
      if (food.flags.includes('deleted') || food.flags.includes('blocked')) {
        return null;
      }
      return {food, sourceIndex};
    }
    return null;
  }

  private withReplacement(
    item: FoundFood,
    providers: readonly {provider: FoodProvider; sourceIndex: number}[],
    kinds: ReadonlySet<FoodKind> | null,
  ): FoundFood {
    if (item.food.kind !== 'catalog') return item;
    const ownKey = this.replacements.ownKeyFor(item.food.food_key);
    if (ownKey === null) return item;
    if (kinds !== null && !kinds.has('own')) {
      return {...item, replacementBlocked: true};
    }
    const own = this.lookupOwn(ownKey, providers, kinds);
    if (own === null) return item;
    return {...item, food: own.food, replacementBlocked: false};
  }

  private collectWords(
    providers: readonly {provider: FoodProvider; sourceIndex: number}[],
    text: string,
    wordGroups: readonly (readonly string[])[],
    limit: number,
    kinds: ReadonlySet<FoodKind> | null,
  ): FoundFood[] {
    return this.collect(
      providers,
      {text, wordGroups, mode: 'words', limit},
      kinds,
    );
  }

  private collectTypo(
    providers: readonly {provider: FoodProvider; sourceIndex: number}[],
    text: string,
    wordGroups: readonly (readonly string[])[],
    limit: number,
    kinds: ReadonlySet<FoodKind> | null,
  ): FoundFood[] {
    return this.collect(
      providers,
      {text, wordGroups, mode: 'typo', limit},
      kinds,
    );
  }

  private collect(
    providers: readonly {provider: FoodProvider; sourceIndex: number}[],
    query: FindQuery,
    kinds: ReadonlySet<FoodKind> | null,
  ): FoundFood[] {
    const found: FoundFood[] = [];
    for (const {provider, sourceIndex} of providers) {
      const items = provider.find(query);
      items.forEach((food, providerOrder) => {
        if (kinds !== null && !kinds.has(food.kind)) return;
        if (food.flags.includes('deleted') || food.flags.includes('blocked')) {
          return;
        }
        const match: FoodCandidate['match'] =
          query.mode === 'typo'
            ? 'typo'
            : isExactName(food, query.text)
              ? 'exact'
              : 'words';
        const item: FoundFood = {
          food,
          match,
          sourceIndex,
          providerOrder,
          learned: false,
          replacementBlocked: false,
        };
        found.push(this.withReplacement(item, providers, kinds));
      });
    }
    return found;
  }
}
