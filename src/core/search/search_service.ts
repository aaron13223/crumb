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
import {
  RARE_WORD_MAX,
  brandMentionedInText,
  brandsMatch,
  extraWordsForFood,
  fitWithoutExtraWords,
  hasDryMarker,
  isExactName,
  nameHasBrand,
} from './word_match.ts';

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
  readonly matchText: string;
  readonly matchGroups: readonly (readonly string[])[];
  readonly sourceIndex: number;
  readonly providerOrder: number;
  readonly learned: boolean;
  readonly repaired: boolean;
  readonly alternate: boolean;
  readonly prefix: boolean;
  readonly replacementBlocked: boolean;
}

interface UntieredRow {
  readonly candidate: FoodCandidate;
  readonly sourceIndex: number;
  readonly providerOrder: number;
  readonly eaten: EatenHistory | null;
  readonly learned: boolean;
  readonly matchGroups: readonly (readonly string[])[];
  readonly fullFit: boolean;
  readonly goodWordMatch: boolean;
  readonly goodMatch: boolean;
  readonly repaired: boolean;
  readonly alternate: boolean;
  readonly prefix: boolean;
  readonly extraWords: number;
  readonly exact: boolean;
  readonly catalogRank: CatalogRankInfo | undefined;
  readonly replacementBlocked: boolean;
}

interface CandidateRow extends UntieredRow {
  readonly repairTier: number;
}

function compareLastEaten(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left < right ? 1 : -1;
}

/**
 * Gives each row its place in the repair order: repaired names that fit better
 * than all word matches, then word matches, then the other repaired names. One
 * number for each row keeps the order the same for each input order.
 */
function withRepairTiers(rows: readonly UntieredRow[]): CandidateRow[] {
  const words = rows.filter(
    row => !row.learned && !row.repaired && !row.alternate && !row.prefix,
  );
  const fewestExtra = words.some(row => row.goodWordMatch)
    ? 0
    : Math.min(...words.map(row => row.extraWords));
  return rows.map(row => ({
    ...row,
    repairTier: !row.repaired ? 1 : row.extraWords < fewestExtra ? 0 : 2,
  }));
}

function compareRows(left: CandidateRow, right: CandidateRow): number {
  if (left.learned !== right.learned) return left.learned ? -1 : 1;
  if (left.fullFit !== right.fullFit) return left.fullFit ? -1 : 1;
  if (left.goodMatch !== right.goodMatch) return left.goodMatch ? -1 : 1;
  if (left.repairTier !== right.repairTier) {
    return left.repairTier - right.repairTier;
  }
  if (left.exact !== right.exact) return left.exact ? -1 : 1;
  const leftOrigin = left.prefix ? 2 : left.alternate ? 1 : 0;
  const rightOrigin = right.prefix ? 2 : right.alternate ? 1 : 0;
  if (leftOrigin !== rightOrigin) return leftOrigin - rightOrigin;
  if (left.prefix && right.prefix) {
    if (left.sourceIndex !== right.sourceIndex) {
      return left.sourceIndex - right.sourceIndex;
    }
    if (left.providerOrder !== right.providerOrder) {
      return left.providerOrder - right.providerOrder;
    }
  }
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
  prefix: boolean,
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
  if (prefix) warnings.push('this is a match by the beginning of a word');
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

    let wordGroups = this.groupsFor(normalized);
    const parsed = this.portions.readQuery(normalized);
    let searchText = normalized;
    let useParsedAmount = false;
    let fullQueryMode = false;
    let found: FoundFood[];
    if (normalized !== '' && parsed.text !== normalized) {
      const fullFound = this.collectWords(
        usableProviders,
        normalized,
        wordGroups,
        pool,
        kinds,
      );
      const fullFitFound = fullFound.some(item =>
        this.explainsFullQuery(item.food, normalized, wordGroups),
      );
      if (fullFitFound) {
        found = fullFound;
        fullQueryMode = true;
      } else {
        const strippedGroups = this.groupsFor(parsed.text);
        const strippedFound =
          parsed.text === ''
            ? []
            : this.collectWords(
                usableProviders,
                parsed.text,
                strippedGroups,
                pool,
                kinds,
              );
        if (strippedFound.length > 0) {
          found = strippedFound;
          searchText = parsed.text;
          wordGroups = strippedGroups;
          useParsedAmount = true;
        } else {
          found = fullFound;
        }
      }
    } else {
      found = this.collectWords(
        usableProviders,
        normalized,
        wordGroups,
        pool,
        kinds,
      );
    }

    if (searchText !== '') {
      const wordFound = found.length;
      const bestWord = found[0];
      const bestUnexplained =
        bestWord !== undefined &&
        !this.explainsFullQuery(
          bestWord.food,
          bestWord.matchText,
          bestWord.matchGroups,
        );
      const goodWordMatch = found.some(item =>
        this.explainsFullQuery(item.food, item.matchText, item.matchGroups),
      );
      let goodFallback = false;
      if (!goodWordMatch) {
        const alternates = this.collectAlternates(
          usableProviders,
          searchText,
          pool,
          kinds,
        );
        if (alternates.length > 0) {
          found.push(...alternates);
          goodFallback = alternates.some(item =>
            this.explainsFullQuery(item.food, item.matchText, item.matchGroups),
          );
        }
        if (!goodFallback) {
          const prefixes = this.collectPrefix(
            usableProviders,
            searchText,
            wordGroups,
            pool,
            kinds,
          );
          if (prefixes.length > 0) {
            found.push(...prefixes);
            goodFallback = prefixes.some(item =>
              this.explainsPrefixQuery(
                item.food,
                item.matchText,
                item.matchGroups,
              ),
            );
          }
        }
      }
      const needsRepair =
        wordFound === 0 ||
        bestUnexplained ||
        this.queryHasRareWord(usableProviders, searchText);
      if (needsRepair && !goodFallback) {
        const repairedFound: FoundFood[] = [];
        const corrected = this.repairText(usableProviders, searchText);
        if (corrected !== null) {
          const correctedGroups = this.groupsFor(corrected);
          repairedFound.push(
            ...this.collectWords(
              usableProviders,
              corrected,
              correctedGroups,
              pool,
              kinds,
              true,
            ),
          );
        }
        if (wordFound === 0 && repairedFound.length === 0) {
          found.push(
            ...this.collectTypo(
              usableProviders,
              searchText,
              wordGroups,
              pool,
              kinds,
            ),
          );
        }
        found.push(...repairedFound);
      }
    }

    const learnedRecord =
      normalized === '' ? null : this.learned.get(normalized);
    const learnedFound =
      learnedRecord === null
        ? null
        : this.lookupLearned(learnedRecord.food_key, usableProviders, kinds);

    let amount = input.amount;
    let unit = input.unit;
    // Only together: amount 2 from the client must not take "ml" from the text.
    if (useParsedAmount && amount === undefined && unit === undefined) {
      amount = parsed.amount;
      unit = parsed.unit;
    }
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

    const replacedFound = this.applyReplacements(found, usableProviders, kinds);
    const byKey = new Map<string, FoundFood>();
    for (const item of replacedFound) {
      const known = byKey.get(item.food.food_key);
      if (known === undefined) {
        byKey.set(item.food.food_key, item);
      } else if (known.repaired && !item.repaired) {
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
        matchText: searchText,
        matchGroups: wordGroups,
        sourceIndex: learnedFound.sourceIndex,
        providerOrder: -1,
        learned: true,
        repaired: false,
        alternate: false,
        prefix: false,
        replacementBlocked: learnedFound.replacementBlocked,
      });
    }

    const items = [...byKey.values()];
    const keyLists = this.keysOfAll(items.map(item => item.food.food_key));
    const eatenList = this.eatenAll(keyLists);
    const untiered: UntieredRow[] = [];
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      if (item === undefined) continue;
      const food = item.food;
      const matchedBrand = this.matchedBrandFor(food, item.matchText);
      const extraWords = extraWordsForFood(
        food,
        item.matchText,
        item.matchGroups,
        matchedBrand,
        item.prefix,
      ).words.length;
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
        warnings: warningsFor(
          food,
          portion,
          nutrients,
          item.match,
          item.prefix,
        ),
      };
      const dryDemoted =
        !hasDryMarker(searchText) && food.flags.includes('dry_values');
      const exact =
        !dryDemoted &&
        (item.match === 'exact' ||
          (item.match === 'words' && isExactName(food, searchText)));
      const eaten = eatenList[index] ?? null;
      untiered.push({
        candidate,
        sourceIndex: item.sourceIndex,
        providerOrder: item.providerOrder,
        eaten: eaten !== null && eaten.uses > 0 ? eaten : null,
        learned: item.learned,
        matchGroups: item.matchGroups,
        fullFit:
          fullQueryMode && this.explainsFullQuery(food, normalized, wordGroups),
        goodWordMatch:
          !item.learned &&
          !item.repaired &&
          item.matchText === searchText &&
          this.explainsFullQuery(food, searchText, wordGroups),
        goodMatch:
          !item.learned &&
          !item.repaired &&
          (item.alternate || item.prefix) &&
          (item.prefix
            ? this.explainsPrefixQuery(food, item.matchText, item.matchGroups)
            : this.explainsFullQuery(food, item.matchText, item.matchGroups)),
        repaired: item.repaired,
        alternate: item.alternate,
        prefix: item.prefix,
        extraWords,
        exact,
        catalogRank: rankOf(food),
        replacementBlocked: item.replacementBlocked,
      });
    }

    const rows = withRepairTiers(untiered).sort(compareRows);
    const top = rows[0];
    const notSureBecause =
      top === undefined
        ? ['No food matched that search.']
        : sureRule({
            query: searchText,
            learnedWords: normalized,
            synonyms: this.synonyms,
            candidate: top.candidate,
            peers: rows.map(row => row.candidate),
            learned: top.learned ? learnedRecord : null,
            candidateRank: top.catalogRank,
            peerRanks: rows.map(row => row.catalogRank),
            replacedByOwn: top.replacementBlocked,
            mainNameRequired: searchText !== normalized,
            ...(top.alternate ? {wordGroups: top.matchGroups} : {}),
            prefixMatch: top.prefix,
            isRareNameWord: this.rareNameWordChecker(usableProviders),
          });
    return {
      query: input.query,
      sure: notSureBecause.length === 0,
      not_sure_because: notSureBecause,
      candidates: rows.slice(0, limit).map(row => row.candidate),
    };
  }

  private queryHasRareWord(
    providers: readonly {provider: FoodProvider; sourceIndex: number}[],
    text: string,
  ): boolean {
    const words = wordsOf(text).filter(
      word => word.length >= 3 && !/\d/.test(word),
    );
    if (words.length === 0) return false;
    for (const {provider} of providers) {
      for (const word of words) {
        if (provider.isRareWord !== undefined) {
          if (provider.isRareWord(word)) return true;
          continue;
        }
        if (provider.wordCount === undefined) continue;
        if (provider.wordCount(word) <= RARE_WORD_MAX) return true;
      }
    }
    return false;
  }

  private repairText(
    providers: readonly {provider: FoodProvider; sourceIndex: number}[],
    text: string,
  ): string | null {
    for (const {provider} of providers) {
      if (provider.repairQuery === undefined) continue;
      const corrected = provider.repairQuery(text);
      if (corrected !== null && corrected !== text && corrected !== '') {
        return corrected;
      }
    }
    return null;
  }

  private groupsFor(text: string): string[][] {
    if (text === '') return [];
    const groups = this.synonyms.groups(text);
    return groups.length === 0 ? wordsOf(text).map(word => [word]) : groups;
  }

  private matchedBrandFor(food: FoodItem, queryText: string): string | null {
    const foodBrand =
      food.brand === null ? null : normalizeText(food.brand) || null;
    if (food.brand !== null && brandMentionedInText(food.brand, queryText)) {
      return foodBrand;
    }
    const raw = this.synonyms.brand(queryText);
    if (raw === null) return null;
    const requestBrand = normalizeText(raw);
    if (requestBrand === '') return null;
    if (
      brandsMatch(requestBrand, foodBrand) ||
      nameHasBrand(food, requestBrand)
    ) {
      return foodBrand ?? requestBrand;
    }
    return null;
  }

  private explainsFullQuery(
    food: FoodItem,
    queryText: string,
    groups: readonly (readonly string[])[],
  ): boolean {
    return fitWithoutExtraWords(
      food,
      queryText,
      groups,
      this.matchedBrandFor(food, queryText),
    ).fits;
  }

  private explainsPrefixQuery(
    food: FoodItem,
    queryText: string,
    groups: readonly (readonly string[])[],
  ): boolean {
    return fitWithoutExtraWords(
      food,
      queryText,
      groups,
      this.matchedBrandFor(food, queryText),
      true,
    ).fits;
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

  private applyReplacements(
    items: readonly FoundFood[],
    providers: readonly {provider: FoodProvider; sourceIndex: number}[],
    kinds: ReadonlySet<FoodKind> | null,
  ): FoundFood[] {
    const catalogKeys = items
      .filter(item => item.food.kind === 'catalog')
      .map(item => item.food.food_key);
    if (catalogKeys.length === 0) return [...items];
    const batch =
      this.replacements.ownKeysFor === undefined
        ? undefined
        : this.replacements.ownKeysFor(catalogKeys);
    const cache = new Map<string, string | null>();
    return items.map(item => {
      if (item.food.kind !== 'catalog') return item;
      const fromBatch = batch?.get(item.food.food_key);
      const ownKey =
        fromBatch === undefined
          ? this.cachedOwnKey(item.food.food_key, cache)
          : fromBatch;
      if (ownKey === null) return item;
      if (kinds !== null && !kinds.has('own')) {
        return {...item, replacementBlocked: true};
      }
      const own = this.lookupOwn(ownKey, providers, kinds);
      if (own === null) return item;
      return {...item, food: own.food, replacementBlocked: false};
    });
  }

  private cachedOwnKey(
    catalogKey: string,
    cache: Map<string, string | null>,
  ): string | null {
    const known = cache.get(catalogKey);
    if (known !== undefined) return known;
    const value = this.replacements.ownKeyFor(catalogKey);
    cache.set(catalogKey, value);
    return value;
  }

  private keysOfAll(
    foodKeys: readonly string[],
  ): readonly (readonly string[])[] {
    const cache = new Map<string, readonly string[]>();
    const batch =
      this.replacements.keysOfMany === undefined
        ? undefined
        : this.replacements.keysOfMany(foodKeys);
    return foodKeys.map(key => {
      const fromBatch = batch?.get(key);
      if (fromBatch !== undefined) return fromBatch;
      const known = cache.get(key);
      if (known !== undefined) return known;
      const value = this.replacements.keysOf(key);
      cache.set(key, value);
      return value;
    });
  }

  private eatenAll(
    keyLists: readonly (readonly string[])[],
  ): readonly (EatenHistory | null)[] {
    if (this.eatenBefore.getMany !== undefined) {
      return this.eatenBefore.getMany(keyLists);
    }
    return keyLists.map(keys => this.eatenBefore.get(keys));
  }

  private rareNameWordChecker(
    providers: readonly {provider: FoodProvider; sourceIndex: number}[],
  ): ((word: string) => boolean) | undefined {
    for (const {provider} of providers) {
      if (provider.isRareNameWord !== undefined) {
        return word => provider.isRareNameWord?.(word) ?? false;
      }
    }
    return undefined;
  }

  private bestSplit(
    token: string,
    count: (word: string) => number,
  ): string[] | null {
    interface Part {
      readonly words: string[];
      readonly score: number;
    }
    const dp: Array<Part | null> = Array.from(
      {length: token.length + 1},
      () => null,
    );
    dp[0] = {words: [], score: 0};
    for (let start = 0; start < token.length; start++) {
      const base = dp[start];
      if (base === null || base === undefined) continue;
      for (let end = start + 2; end <= token.length; end++) {
        if (start === 0 && end === token.length) continue;
        const part = token.slice(start, end);
        if (part.length > 20) continue;
        const partCount = count(part);
        if (partCount <= 0) continue;
        const candidate: Part = {
          words: [...base.words, part],
          score: base.score + Math.log2(partCount + 1),
        };
        const current = dp[end];
        if (
          current === null ||
          current === undefined ||
          candidate.words.length < current.words.length ||
          (candidate.words.length === current.words.length &&
            candidate.score > current.score)
        ) {
          dp[end] = candidate;
        }
      }
    }
    const best = dp[token.length];
    if (best === null || best === undefined || best.words.length < 2) {
      return null;
    }
    return best.words;
  }

  private alternateTexts(
    providers: readonly {provider: FoodProvider; sourceIndex: number}[],
    text: string,
  ): string[] {
    const withCount = providers.find(
      ({provider}) => provider.wordCount !== undefined,
    )?.provider;
    if (withCount?.wordCount === undefined) return [];
    const tokens = wordsOf(text);
    if (tokens.length === 0 || tokens.length > 12) return [];
    const wordsToCount = new Set<string>();
    for (let index = 0; index + 1 < tokens.length; index++) {
      for (let span = 2; span <= 3 && index + span <= tokens.length; span++) {
        const joined = tokens.slice(index, index + span).join('');
        if (joined.length >= 2) wordsToCount.add(joined);
      }
    }
    for (const token of tokens) {
      if (token.length < 4 || /^\d+$/.test(token)) continue;
      for (let start = 0; start < token.length; start++) {
        for (let end = start + 2; end <= token.length; end++) {
          if (start === 0 && end === token.length) continue;
          if (end - start > 20) continue;
          wordsToCount.add(token.slice(start, end));
        }
      }
    }
    const requested = [...wordsToCount];
    const counts = new Map<string, number>();
    if (withCount.wordCounts !== undefined) {
      const values = withCount.wordCounts(requested);
      requested.forEach((word, index) => counts.set(word, values[index] ?? 0));
    } else {
      for (const word of requested) {
        counts.set(word, withCount.wordCount?.(word) ?? 0);
      }
    }
    const count = (word: string): number => counts.get(word) ?? 0;
    const candidates: Array<{readonly text: string; readonly score: number}> =
      [];
    for (let index = 0; index + 1 < tokens.length; index++) {
      for (let span = 2; span <= 3 && index + span <= tokens.length; span++) {
        const joined = tokens.slice(index, index + span).join('');
        const joinedCount = count(joined);
        if (joinedCount <= 0) continue;
        const next = [
          ...tokens.slice(0, index),
          joined,
          ...tokens.slice(index + span),
        ].join(' ');
        if (next !== text) {
          candidates.push({text: next, score: Math.log2(joinedCount + 1)});
        }
      }
    }
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index] ?? '';
      if (token.length < 4 || /^\d+$/.test(token)) continue;
      const split = this.bestSplit(token, count);
      if (split === null) continue;
      const next = [
        ...tokens.slice(0, index),
        ...split,
        ...tokens.slice(index + 1),
      ].join(' ');
      if (next !== text) {
        const score = split.reduce(
          (total, part) => total + Math.log2(count(part) + 1),
          0,
        );
        candidates.push({text: next, score});
      }
    }
    const seen = new Set<string>([text]);
    const unique: Array<{readonly text: string; readonly score: number}> = [];
    for (const item of candidates) {
      if (seen.has(item.text)) continue;
      seen.add(item.text);
      unique.push(item);
    }
    unique.sort(
      (left, right) =>
        right.score - left.score || (left.text < right.text ? -1 : 1),
    );
    return unique.slice(0, 4).map(item => item.text);
  }

  private collectAlternates(
    providers: readonly {provider: FoodProvider; sourceIndex: number}[],
    text: string,
    limit: number,
    kinds: ReadonlySet<FoodKind> | null,
  ): FoundFood[] {
    const found: FoundFood[] = [];
    for (const alternateText of this.alternateTexts(providers, text)) {
      const alternateGroups = this.groupsFor(alternateText);
      if (alternateGroups.length === 0) continue;
      const items = this.collectWords(
        providers,
        alternateText,
        alternateGroups,
        limit,
        kinds,
      ).map(item => ({...item, alternate: true}));
      found.push(...items);
      if (
        items.some(item =>
          this.explainsFullQuery(item.food, item.matchText, item.matchGroups),
        )
      ) {
        break;
      }
    }
    return found;
  }

  private collectPrefix(
    providers: readonly {provider: FoodProvider; sourceIndex: number}[],
    text: string,
    wordGroups: readonly (readonly string[])[],
    limit: number,
    kinds: ReadonlySet<FoodKind> | null,
  ): FoundFood[] {
    const last = wordsOf(text).at(-1);
    if (
      last === undefined ||
      last.length < 2 ||
      last.length > 32 ||
      !/\p{L}/u.test(last)
    ) {
      return [];
    }
    const prefixProviders = providers.filter(
      ({provider}) => provider.prefixSearch === true,
    );
    if (prefixProviders.length === 0) return [];
    return this.collect(
      prefixProviders,
      {text, wordGroups, mode: 'prefix', limit},
      kinds,
      false,
    );
  }

  private collectWords(
    providers: readonly {provider: FoodProvider; sourceIndex: number}[],
    text: string,
    wordGroups: readonly (readonly string[])[],
    limit: number,
    kinds: ReadonlySet<FoodKind> | null,
    repaired = false,
  ): FoundFood[] {
    return this.collect(
      providers,
      {text, wordGroups, mode: 'words', limit},
      kinds,
      repaired,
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
    forceRepair = false,
  ): FoundFood[] {
    const found: FoundFood[] = [];
    for (const {provider, sourceIndex} of providers) {
      const items = provider.find(query);
      items.forEach((food, providerOrder) => {
        if (kinds !== null && !kinds.has(food.kind)) return;
        if (food.flags.includes('deleted') || food.flags.includes('blocked')) {
          return;
        }
        const repaired = forceRepair || query.mode === 'typo';
        const prefix = query.mode === 'prefix';
        const match: FoodCandidate['match'] = repaired
          ? 'typo'
          : isExactName(food, query.text)
            ? 'exact'
            : 'words';
        const item: FoundFood = {
          food,
          match,
          matchText: query.text,
          matchGroups: query.wordGroups,
          sourceIndex,
          providerOrder,
          learned: false,
          repaired,
          alternate: false,
          prefix,
          replacementBlocked: false,
        };
        found.push(item);
      });
    }
    return found;
  }
}
