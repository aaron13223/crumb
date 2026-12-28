/** @fileoverview The five conditions and the learned-name rule for a sure match. */
import type {FoodCandidate} from '../../schemas/foods.ts';
import type {LearnedName, Synonyms} from '../contracts/food_lookup.ts';
import type {CatalogRankInfo} from './catalog_rank.ts';
import {normalizeText, singular, wordsOf} from '../text/normalize.ts';
import {
  brandWordForms,
  brandsMatch,
  fitWithoutExtraWords,
  groupMatchesWords,
  isExactName,
  nameFitsWithoutExtraWords,
  nameHasBrand,
  singularWords,
} from './word_match.ts';

const USER_FOOD_KINDS = new Set(['own', 'recipe', 'meal']);

/** The data that the sure rule uses to judge the first candidate. */
export interface SureCheck {
  /** Normalized request text for the food match. */
  readonly query: string;
  /** Normalized full request text for a learned name. */
  readonly learnedWords?: string;
  readonly synonyms: Synonyms;
  readonly candidate: FoodCandidate;
  /** All candidates, including `candidate` itself. */
  readonly peers: readonly FoodCandidate[];
  /** The learned entry for this query, when there is one. */
  readonly learned: LearnedName | null;
  /** Catalog rank and source of the first candidate. */
  readonly candidateRank?: CatalogRankInfo;
  /** Catalog ranks and sources aligned with `peers`. */
  readonly peerRanks?: readonly (CatalogRankInfo | undefined)[];
  /** True when an own food replaces the first candidate but is not requested. */
  readonly replacedByOwn?: boolean;
  /** True when Crumb removed amount or size words from the request. */
  readonly mainNameRequired?: boolean;
  /** The groups to use for the food match when they differ from the request. */
  readonly wordGroups?: readonly (readonly string[])[];
  /** True when the candidate matches the start of the last request word. */
  readonly prefixMatch?: boolean;
  /** True when very few names contain exactly this word. */
  readonly isRareNameWord?: (word: string) => boolean;
}

/**
 * True when a food with a rank is the usual one of two foods with the same
 * name. In one source, the peer then has no rank. A peer from a later source
 * has a lower priority, so its rank is not compared.
 */
function isMoreCommon(
  candidate: CatalogRankInfo | undefined,
  peer: CatalogRankInfo | undefined,
): boolean {
  if (candidate === undefined || peer === undefined) return false;
  if (candidate.rank === null) return false;
  if (candidate.sourcePosition === peer.sourcePosition) {
    return peer.rank === null;
  }
  return candidate.sourcePosition < peer.sourcePosition;
}

function brandOf(food: FoodCandidate['food']): string | null {
  if (food.brand === null) return null;
  const brand = normalizeText(food.brand);
  return brand === '' ? null : brand;
}

function isUserFood(food: FoodCandidate['food']): boolean {
  return USER_FOOD_KINDS.has(food.kind);
}

/**
 * The user's own foods and checked menus win over a catalog row of the same
 * name, so such a row is no rival for them.
 */
function outranks(
  food: FoodCandidate['food'],
  peer: FoodCandidate['food'],
): boolean {
  const isCatalog = peer.kind === 'catalog';
  return isCatalog && (isUserFood(food) || food.kind === 'menu');
}

function per100gKcal(candidate: FoodCandidate): number | null {
  if (candidate.food.basis === 'per_100g') {
    return candidate.food.nutrients.kcal;
  }
  if (
    candidate.food.serving_grams !== null &&
    candidate.food.nutrients.kcal !== null
  ) {
    return (candidate.food.nutrients.kcal * 100) / candidate.food.serving_grams;
  }
  if (candidate.portion.grams !== null && candidate.nutrients.kcal !== null) {
    return (candidate.nutrients.kcal * 100) / candidate.portion.grams;
  }
  return null;
}

function kcalsDifferByMoreThanTenPercent(a: number, b: number): boolean {
  const larger = Math.max(a, b);
  if (larger === 0) return false;
  return Math.abs(a - b) > larger * 0.1;
}

function compareKcals(candidate: FoodCandidate, peer: FoodCandidate): boolean {
  if (
    candidate.portion.known &&
    peer.portion.known &&
    candidate.nutrients.kcal !== null &&
    peer.nutrients.kcal !== null
  ) {
    return kcalsDifferByMoreThanTenPercent(
      candidate.nutrients.kcal,
      peer.nutrients.kcal,
    );
  }
  const left = per100gKcal(candidate);
  const right = per100gKcal(peer);
  return (
    left !== null &&
    right !== null &&
    kcalsDifferByMoreThanTenPercent(left, right)
  );
}

/**
 * Returns plain-language reasons why the first candidate is not sure. An
 * empty list means the first candidate passes every condition.
 */
export function sureRule(check: SureCheck): string[] {
  const {candidate, peers, synonyms} = check;
  const query = normalizeText(check.query);
  const reasons: string[] = [];
  const safety = new Set<string>();
  const add = (reason: string): void => {
    if (!safety.has(reason)) {
      safety.add(reason);
      reasons.push(reason);
    }
  };

  let wordGroups =
    check.wordGroups ?? (query === '' ? [] : synonyms.groups(query));
  if (query !== '' && wordGroups.length === 0) {
    wordGroups = wordsOf(query).map(word => [word]);
  }
  const isPrefix = check.prefixMatch === true;
  const requestBrandRaw = query === '' ? null : synonyms.brand(query);
  const requestBrand =
    requestBrandRaw === null ? null : normalizeText(requestBrandRaw) || null;
  const foodBrand = brandOf(candidate.food);
  const brandMatched =
    requestBrand !== null &&
    (brandsMatch(requestBrand, foodBrand) ||
      nameHasBrand(candidate.food, requestBrand));
  const matchedBrand =
    requestBrand !== null && brandMatched ? (foodBrand ?? requestBrand) : null;

  const candidateExact = isExactName(candidate.food, query);
  const learnedQuery = normalizeText(check.learnedWords ?? query);
  const learnedApplies =
    check.learned !== null &&
    normalizeText(check.learned.words) === learnedQuery;
  const corrected =
    learnedApplies && check.learned !== null && check.learned.corrected;

  let topFits = false;

  if (isPrefix) {
    add('This is a match by the beginning of a word, not a full word.');
  }

  if (!corrected) {
    const names = [candidate.food.name, ...candidate.food.aliases];
    const brandWords = foodBrand === null ? [] : brandWordForms(foodBrand);
    let anyNameMatches = true;
    if (!isPrefix) {
      anyNameMatches = names.some(name => {
        const haystack = [...singularWords(name), ...brandWords];
        return wordGroups.every(group => groupMatchesWords(group, haystack));
      });
      if (!anyNameMatches) {
        const missing = wordGroups.find(
          group =>
            !names.some(name =>
              groupMatchesWords(group, [...singularWords(name), ...brandWords]),
            ),
        );
        const word = missing?.[0];
        add(
          word === undefined
            ? 'No single food name has all the words you asked for.'
            : `The food does not match the word "${word}".`,
        );
      }
    }

    if (requestBrand !== null) {
      if (!brandMatched) {
        add(
          `You asked for the brand "${requestBrand}", but this food is not that brand.`,
        );
      }
    } else if (foodBrand !== null && !isUserFood(candidate.food)) {
      add(
        `This food has the brand "${candidate.food.brand}", which you did not name.`,
      );
    }

    if (!isPrefix) {
      const extra = fitWithoutExtraWords(
        candidate.food,
        query,
        wordGroups,
        matchedBrand,
      );
      topFits = extra.fits;
      if (anyNameMatches && !extra.fits) {
        add(
          extra.words.length === 0
            ? 'The food name has words you did not ask for.'
            : `The food name has extra words you did not ask for: ${extra.words
                .map(word => `"${word}"`)
                .join(', ')}.`,
        );
      }

      if (check.mainNameRequired === true) {
        const main = nameFitsWithoutExtraWords(
          candidate.food.name,
          query,
          wordGroups,
          matchedBrand,
        );
        if (!main.fits) {
          add(
            'Crumb removed words from the request. The main food name does not explain the other words.',
          );
        }
      }

      if (check.isRareNameWord !== undefined) {
        const queryWords = wordsOf(query);
        if (queryWords.length === 1) {
          const word = queryWords[0] ?? '';
          if (word.length >= 3 && word.length <= 4 && !/\d/.test(word)) {
            const terms = new Set(
              wordGroups.flatMap(group =>
                group.flatMap(term => singularWords(term)),
              ),
            );
            const matchingNames = names.filter(
              name =>
                nameFitsWithoutExtraWords(name, query, wordGroups, matchedBrand)
                  .fits,
            );
            if (matchingNames.length > 0) {
              let onlyRare = true;
              for (const name of matchingNames) {
                const matched = wordsOf(normalizeText(name)).filter(raw => {
                  const simple = singular(raw);
                  return terms.has(simple) || simple === singular(word);
                });
                if (
                  matched.length === 0 ||
                  matched.some(raw => !check.isRareNameWord?.(raw))
                ) {
                  onlyRare = false;
                  break;
                }
              }
              if (onlyRare) {
                add(
                  'The request is short and matches only a rare food name word.',
                );
              }
            }
          }
        }
      }
    }

    if (topFits) {
      for (const [peerIndex, peer] of peers.entries()) {
        if (peer.food.food_key === candidate.food.food_key) continue;
        if (outranks(candidate.food, peer.food)) continue;
        if (peer.food.flags.includes('dry_values')) continue;
        if (candidateExact && !isExactName(peer.food, query)) continue;
        if (
          candidateExact &&
          foodBrand === null &&
          isMoreCommon(check.candidateRank, check.peerRanks?.[peerIndex])
        ) {
          continue;
        }
        const peerBrand = brandOf(peer.food);
        if (
          requestBrand === null &&
          foodBrand === null &&
          peerBrand !== null &&
          !isUserFood(peer.food)
        ) {
          continue;
        }
        const peerBrandMatched =
          requestBrand !== null &&
          (brandsMatch(requestBrand, peerBrand) ||
            nameHasBrand(peer.food, requestBrand));
        if (requestBrand !== null && !peerBrandMatched) continue;
        const peerMatchedBrand =
          requestBrand !== null && peerBrandMatched
            ? (peerBrand ?? requestBrand)
            : null;
        const peerExtra = fitWithoutExtraWords(
          peer.food,
          query,
          wordGroups,
          peerMatchedBrand,
        );
        if (!peerExtra.fits) continue;
        if (compareKcals(candidate, peer)) {
          add(
            `Another close match ("${peer.food.name}") has a different kcal, so there is no one clear winner.`,
          );
          break;
        }
      }
    }
  }

  if (check.replacedByOwn === true) {
    add('An own food replaces this catalog food.');
  }

  if (candidate.food.flags.length > 0) {
    for (const flag of candidate.food.flags) {
      add(
        flag === 'dry_values'
          ? 'The food is marked "dry_values": its values are for the raw, dry food. Choose it only for a dry weight, for example in a recipe.'
          : `The food is marked "${flag}".`,
      );
    }
  }
  if (candidate.food.nutrients.kcal === null) {
    add('The kcal for this food is not known.');
  } else if (candidate.portion.known && candidate.nutrients.kcal === null) {
    add('The kcal for the portion is not known.');
  }
  if (!candidate.portion.known) {
    add('The portion is not known.');
  }
  if (candidate.food.estimate) {
    add('The values for this food are an estimate.');
  }
  if (!corrected && candidate.match === 'typo') {
    add('This is a typo match, not an exact or word match.');
  }

  return reasons;
}
