/** @fileoverview How foods from all sources are read and found. */
import type {FoodKind} from '../../schemas/common.ts';
import type {
  FoodItem,
  PastFood,
  Portion,
  SearchFoodInput,
  SearchFoodOutput,
} from '../../schemas/foods.ts';

/** Reads one food by key. */
export interface FoodLookup {
  /**
   * Returns null for an unknown key. A deleted item is returned too, with the
   * flag `deleted`, so that old references keep a name.
   */
  get(foodKey: string): FoodItem | null;
}

/** What a provider is asked to find. */
export interface FindQuery {
  /** Normalized request (`normalizeText`). */
  readonly text: string;
  /**
   * One group for each request word: the word and its synonyms, normalized.
   * `words` mode matches a food when each group has at least one hit. A synonym
   * can have more than one word, and must then match as a phrase.
   */
  readonly wordGroups: readonly (readonly string[])[];
  /** `prefix` finds an opening of the last word. `typo` finds similar spellings. */
  readonly mode: 'words' | 'prefix' | 'typo';
  readonly limit: number;
}

/** A source of foods. Never returns deleted, inactive or blocked foods. */
export interface FoodProvider extends FoodLookup {
  readonly kinds: readonly FoodKind[];
  find(query: FindQuery): FoodItem[];
  /** Counts the names that contain a word. */
  wordCount?(word: string): number;
  /** Batched `wordCount` for one search. */
  wordCounts?(words: readonly string[]): readonly number[];
  /** True when the source has very few names with this word. */
  isRareWord?(word: string): boolean;
  /** True when very few names contain exactly this word, with no plural form. */
  isRareNameWord?(word: string): boolean;
  /** True when `find` can search an opening of the last request word. */
  readonly prefixSearch?: boolean;
  /** Corrects rare or unknown words and returns the new text, or null. */
  repairQuery?(text: string): string | null;
}

/** Input of a portion question. */
export interface PortionRequest {
  readonly food: FoodItem;
  /** The words of the request, for item rules such as "medium pizza". */
  readonly words?: string;
  readonly amount?: number;
  readonly unit?: string;
  /** Stated grams win over every rule. */
  readonly grams?: number;
}

/** An amount and unit read from the words of a request. */
export interface QueryAmount {
  readonly amount?: number;
  readonly unit?: string;
  /** The remaining words for the food search. */
  readonly text: string;
}

/** Turns an amount and a unit into a weight or a number of servings. */
export interface PortionService {
  resolve(request: PortionRequest): Portion;
  /** Reads an amount, a unit, and the remaining food words from a query. */
  readQuery(text: string): QueryAmount;
}

/** Other names of food words, from `synonyms.yaml`. */
export interface Synonyms {
  /**
   * Splits a normalized text into word groups for `FindQuery`. A synonym of
   * more than one word ("green gram") is one group.
   */
  groups(text: string): string[][];
  /** The known brand in the text, normalized, or null. */
  brand(text: string): string | null;
}

/** A name that was learned from an earlier log or a correction. */
export interface LearnedName {
  /** Normalized words. */
  readonly words: string;
  readonly food_key: string;
  readonly amount: number | null;
  readonly unit: string | null;
  /** True when the user chose or corrected it. Only then is it sure. */
  readonly corrected: boolean;
  readonly uses: number;
}

/** Store of learned names, in `main.db`. */
export interface LearnedNames {
  get(words: string): LearnedName | null;
  /** Adds one use. A corrected name is never replaced by an uncorrected one. */
  learn(name: Omit<LearnedName, 'uses'>): void;
  list(): LearnedName[];
}

/** Own foods that replace catalog foods, and the keys that are one food. */
export interface Replacements {
  /**
   * The key of the live own food that replaces this catalog food, or null. An
   * old key and the present key of a food give the same result.
   */
  ownKeyFor(catalogKey: string): string | null;
  /**
   * All keys whose log history belongs to this food, the given key first. For
   * an own food with `replaces`, that includes the keys of the catalog food.
   */
  keysOf(foodKey: string): readonly string[];
  /** Batched `ownKeyFor` for one search. */
  ownKeysFor?(catalogKeys: readonly string[]): Map<string, string | null>;
  /** Batched `keysOf` for one search. */
  keysOfMany?(foodKeys: readonly string[]): Map<string, readonly string[]>;
}

/** The candidates of a search, without the foods of the log. */
export type SearchResult = Omit<SearchFoodOutput, 'past_foods'>;

/** Finds foods over all providers and decides if the first one is sure. */
export interface SearchService {
  search(input: SearchFoodInput): SearchResult;
}

/** Finds foods that the user logged before, also without a food key. */
export interface PastFoods {
  find(input: SearchFoodInput): PastFood[];
}
