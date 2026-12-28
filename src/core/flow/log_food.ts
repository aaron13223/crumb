/** @fileoverview `logFood`: resolve every item, then write all or none. */
import type {Nutrients} from '../../schemas/common.ts';
import type {
  FoodCandidate,
  FoodItem,
  SearchFoodOutput,
} from '../../schemas/foods.ts';
import type {
  DaySummary,
  LogEntry,
  LogFoodInput,
  LogFoodOutput,
  LogItem,
} from '../../schemas/log.ts';
import type {NewLogEntry} from '../contracts/log.ts';
import type {RecipeLogRequest} from '../contracts/items.ts';
import {CrumbError} from '../contracts/errors.ts';
import {nutrientsForPortion, unknownNutrients} from '../nutrition/nutrients.ts';
import {normalizeText} from '../text/normalize.ts';
import type {CrumbDeps} from './flow_types.ts';
import type {EntryWhen} from './food_entries.ts';
import {
  duplicateNote,
  entryFromFood,
  exactWordsOf,
  foodFlags,
  isServingUnit,
  overlayStated,
  requireFood,
  unknownUnitError,
} from './food_entries.ts';

/** A learned-name change for one logged item. */
export interface LearnRequest {
  readonly words: string;
  readonly food_key: string;
  readonly amount: number | null;
  readonly unit: string | null;
  readonly corrected: boolean;
}

type SearchRecord =
  | {
      readonly kind: 'sure';
      readonly index: number;
      readonly words: string;
      readonly candidate: FoodCandidate;
    }
  | {
      readonly kind: 'unsure';
      readonly index: number;
      readonly words: string;
      readonly result: SearchFoodOutput;
    };

/** One item after Crumb resolves it. */
export interface ItemPlan {
  readonly entries: NewLogEntry[];
  readonly learn: LearnRequest | null;
  readonly search: SearchRecord | null;
}

interface UnsureOutput {
  readonly index: number;
  readonly words: string;
  readonly sure: boolean;
  readonly not_sure_because: string[];
  readonly candidates: FoodCandidate[];
}

function learnIfNamed(
  item: LogItem,
  foodKey: string,
  corrected: boolean,
): LearnRequest | null {
  // `exact_words` can be a full message with more than one food.
  const words = item.words ?? item.exact_words;
  if (words === undefined || normalizeText(words) === '') return null;
  return {
    words,
    food_key: foodKey,
    amount: item.amount ?? null,
    unit: item.unit ?? null,
    corrected,
  };
}

function statedEntries(
  when: EntryWhen,
  item: LogItem,
  name: string,
  grams: number | null,
  base: Nutrients,
  food: FoodItem | null,
): NewLogEntry[] {
  return [
    {
      food_day: when.food_day,
      eaten_at: when.eaten_at,
      meal: when.meal,
      name,
      amount: item.amount ?? null,
      unit: item.unit ?? null,
      grams,
      nutrients: overlayStated(base, item.nutrients),
      food_key: food?.food_key ?? null,
      source: 'stated',
      exact_words: exactWordsOf(item),
      flags: foodFlags(food, true),
    },
  ];
}

function standardPlan(
  deps: CrumbDeps,
  when: EntryWhen,
  item: LogItem,
  food: FoodItem,
): ItemPlan {
  const portion = deps.portions.resolve({
    food,
    ...(item.words === undefined ? {} : {words: item.words}),
    ...(item.amount === undefined ? {} : {amount: item.amount}),
    ...(item.unit === undefined ? {} : {unit: item.unit}),
    ...(item.grams === undefined ? {} : {grams: item.grams}),
  });
  if (!portion.known) {
    if (typeof item.nutrients?.kcal !== 'number') {
      throw unknownUnitError(food, item.unit ?? null, 'log');
    }
    return {
      entries: statedEntries(
        when,
        item,
        item.name ?? food.name,
        null,
        unknownNutrients(),
        food,
      ),
      learn: learnIfNamed(item, food.food_key, item.words !== undefined),
      search: null,
    };
  }
  const entry = entryFromFood({
    when,
    food,
    portion,
    nutrients: nutrientsForPortion(food, portion),
    item,
    stated: item.nutrients !== undefined,
    ...(item.name === undefined ? {} : {name: item.name}),
  });
  return {
    entries: [entry],
    learn: learnIfNamed(item, food.food_key, item.words !== undefined),
    search: null,
  };
}

function recipePlan(
  deps: CrumbDeps,
  when: EntryWhen,
  item: LogItem,
  food: FoodItem,
  corrected: boolean,
): ItemPlan {
  const byServings = isServingUnit(item.unit) && item.grams === undefined;
  let request: RecipeLogRequest;
  let amount: number;
  let unit: string;
  if (byServings) {
    const servings = item.amount ?? 1;
    request = {id: food.food_key, servings};
    amount = servings;
    unit = item.unit ?? 'serving';
  } else {
    let grams = item.grams;
    if (grams === undefined) {
      const portion = deps.portions.resolve({
        food,
        ...(item.words === undefined ? {} : {words: item.words}),
        ...(item.amount === undefined ? {} : {amount: item.amount}),
        ...(item.unit === undefined ? {} : {unit: item.unit}),
      });
      if (!portion.known || portion.grams === null) {
        throw unknownUnitError(food, item.unit ?? null, 'log');
      }
      grams = portion.grams;
    }
    request = {id: food.food_key, grams};
    amount = grams;
    unit = 'g';
  }
  if (item.changes !== undefined) {
    request = {...request, changes: item.changes};
  }
  const result = deps.recipes.forLog(request);
  return {
    entries: [
      {
        food_day: when.food_day,
        eaten_at: when.eaten_at,
        meal: when.meal,
        name: result.name,
        amount,
        unit,
        grams: result.grams,
        nutrients: overlayStated(result.nutrition.nutrients, item.nutrients),
        food_key: food.food_key,
        source: food.kind,
        exact_words: exactWordsOf(item),
        flags: foodFlags(food, item.nutrients !== undefined),
      },
    ],
    learn: learnIfNamed(item, food.food_key, corrected),
    search: null,
  };
}

function mealPlan(
  deps: CrumbDeps,
  when: EntryWhen,
  item: LogItem,
  food: FoodItem,
  corrected: boolean,
): ItemPlan {
  if (!isServingUnit(item.unit) || item.grams !== undefined) {
    throw unknownUnitError(food, item.unit ?? 'g', 'log');
  }
  if (item.nutrients !== undefined) {
    throw new CrumbError(
      'invalid_input',
      'A saved meal becomes one entry for each food, so it takes no nutrients. ' +
        'Use changes to correct a food, or log a name with nutrients.',
    );
  }
  const factor = item.amount ?? 1;
  const lines = deps.meals.forLog(food.food_key, item.changes, factor);
  return {
    entries: lines.map(line => ({
      food_day: when.food_day,
      eaten_at: when.eaten_at,
      meal: when.meal,
      name: line.name,
      amount: line.amount,
      unit: line.unit,
      grams: line.grams,
      nutrients: line.nutrients,
      food_key: line.food_key,
      source: food.kind,
      exact_words: exactWordsOf(item),
      flags: foodFlags(food, false),
    })),
    learn: learnIfNamed(item, food.food_key, corrected),
    search: null,
  };
}

function keyItemPlan(
  deps: CrumbDeps,
  when: EntryWhen,
  item: LogItem,
  foodKey: string,
): ItemPlan {
  const food = requireFood(deps.lookup, foodKey);
  if (
    item.changes !== undefined &&
    food.kind !== 'recipe' &&
    food.kind !== 'meal'
  ) {
    throw new CrumbError(
      'invalid_input',
      'changes only works with a recipe or a saved meal food_key.',
    );
  }
  if (food.kind === 'recipe') {
    return recipePlan(deps, when, item, food, item.words !== undefined);
  }
  if (food.kind === 'meal') {
    return mealPlan(deps, when, item, food, item.words !== undefined);
  }
  return standardPlan(deps, when, item, food);
}

/** Uses the servings that the search read from the words, for example "2 stew". */
function withSearchServings(item: LogItem, servings: number | null): LogItem {
  if (
    servings === null ||
    item.amount !== undefined ||
    item.unit !== undefined ||
    item.grams !== undefined
  ) {
    return item;
  }
  return {...item, amount: servings};
}

function wordsPlan(
  deps: CrumbDeps,
  when: EntryWhen,
  item: LogItem,
  index: number,
): ItemPlan {
  const words = item.words ?? '';
  if (deps.water.isPlainWater(words)) {
    throw new CrumbError(
      'use_log_water',
      'Plain water is logged with the log_water tool, not log_food. Send the amount and unit to log_water.',
      {tool: 'log_water'},
    );
  }
  const result = deps.search.search({
    query: words,
    ...(item.amount === undefined ? {} : {amount: item.amount}),
    ...(item.unit === undefined ? {} : {unit: item.unit}),
    limit: 5,
  });
  const statedKcal =
    item.nutrients !== undefined &&
    item.nutrients.kcal !== undefined &&
    item.nutrients.kcal !== null;
  if (statedKcal) {
    if (item.changes !== undefined) {
      throw new CrumbError(
        'invalid_input',
        'changes cannot be used with stated nutrients.',
      );
    }
    const match = result.sure ? result.candidates[0] : undefined;
    let base = match === undefined ? unknownNutrients() : match.nutrients;
    let grams = item.grams ?? match?.portion.grams ?? null;
    if (match !== undefined && item.grams !== undefined) {
      const portion = deps.portions.resolve({
        food: match.food,
        words,
        grams: item.grams,
        ...(item.amount === undefined ? {} : {amount: item.amount}),
        ...(item.unit === undefined ? {} : {unit: item.unit}),
      });
      if (portion.known) {
        base = nutrientsForPortion(match.food, portion);
        grams = portion.grams;
      }
    }
    const entries = statedEntries(
      when,
      item,
      words,
      grams,
      base,
      match?.food ?? null,
    );
    return {
      entries,
      learn:
        match === undefined
          ? null
          : learnIfNamed(item, match.food.food_key, false),
      search: null,
    };
  }
  if (!result.sure) {
    return {
      entries: [],
      learn: null,
      search: {kind: 'unsure', index, words, result},
    };
  }
  const candidate = result.candidates[0];
  if (candidate === undefined) {
    throw new CrumbError(
      'invalid_input',
      `Search for "${words}" said it was sure but returned no food.`,
    );
  }
  if (candidate.food.kind === 'recipe') {
    return {
      ...recipePlan(
        deps,
        when,
        withSearchServings(item, candidate.portion.servings),
        candidate.food,
        false,
      ),
      search: {kind: 'sure', index, words, candidate},
    };
  }
  if (candidate.food.kind === 'meal') {
    return {
      ...mealPlan(
        deps,
        when,
        withSearchServings(item, candidate.portion.servings),
        candidate.food,
        false,
      ),
      search: {kind: 'sure', index, words, candidate},
    };
  }
  if (item.changes !== undefined) {
    throw new CrumbError(
      'invalid_input',
      'changes only works with a recipe or a saved meal food_key.',
    );
  }
  let portion = candidate.portion;
  let nutrients = candidate.nutrients;
  if (item.grams !== undefined) {
    const resolved = deps.portions.resolve({
      food: candidate.food,
      words,
      grams: item.grams,
      ...(item.amount === undefined ? {} : {amount: item.amount}),
      ...(item.unit === undefined ? {} : {unit: item.unit}),
    });
    if (!resolved.known) {
      throw unknownUnitError(candidate.food, item.unit ?? null, 'log');
    }
    portion = resolved;
    nutrients = nutrientsForPortion(candidate.food, resolved);
  }
  return {
    entries: [
      entryFromFood({
        when,
        food: candidate.food,
        portion,
        nutrients,
        item,
        stated: item.nutrients !== undefined,
      }),
    ],
    learn: learnIfNamed(item, candidate.food.food_key, false),
    search: {kind: 'sure', index, words, candidate},
  };
}

function namePlan(when: EntryWhen, item: LogItem): ItemPlan {
  if (item.changes !== undefined) {
    throw new CrumbError(
      'invalid_input',
      'changes only works with a recipe or a saved meal food_key.',
    );
  }
  if (item.name === undefined || item.nutrients === undefined) {
    throw new CrumbError(
      'invalid_input',
      'Each item must have words, a food_key, or a name with nutrients.',
    );
  }
  return {
    entries: statedEntries(
      when,
      item,
      item.name,
      item.grams ?? null,
      unknownNutrients(),
      null,
    ),
    learn: null,
    search: null,
  };
}

/** Resolves one item. A later backfill step calls this function. */
export function planItem(
  deps: CrumbDeps,
  when: EntryWhen,
  item: LogItem,
  index: number,
): ItemPlan {
  if (item.food_key !== undefined) {
    return keyItemPlan(deps, when, item, item.food_key);
  }
  if (item.words !== undefined) {
    return wordsPlan(deps, when, item, index);
  }
  return namePlan(when, item);
}

function unsureOutput(plans: readonly ItemPlan[]): UnsureOutput[] {
  const result: UnsureOutput[] = [];
  for (const plan of plans) {
    if (plan.search === null) continue;
    if (plan.search.kind === 'sure') {
      result.push({
        index: plan.search.index,
        words: plan.search.words,
        sure: true,
        not_sure_because: [],
        candidates: [plan.search.candidate],
      });
    } else {
      result.push({
        index: plan.search.index,
        words: plan.search.words,
        sure: false,
        not_sure_because: plan.search.result.not_sure_because,
        candidates: plan.search.result.candidates,
      });
    }
  }
  return result.sort((left, right) => left.index - right.index);
}

function duplicateNotes(
  deps: CrumbDeps,
  entries: readonly NewLogEntry[],
): string[] {
  const notes: string[] = [];
  for (const entry of entries) {
    for (const duplicate of deps.log.findEqual(entry)) {
      notes.push(duplicateNote(duplicate.id));
    }
  }
  return notes;
}

function writePlans(
  deps: CrumbDeps,
  when: EntryWhen,
  plans: readonly ItemPlan[],
  allowDuplicateNotes: boolean,
): {
  entries: LogEntry[];
  notes: string[];
  day: DaySummary;
} {
  const newEntries = plans.flatMap(plan => plan.entries);
  const notes = allowDuplicateNotes ? duplicateNotes(deps, newEntries) : [];
  const entries = deps.log.add(newEntries);
  for (const plan of plans) {
    if (plan.learn !== null) deps.learned.learn(plan.learn);
  }
  return {entries, notes, day: deps.history.day(when.food_day)};
}

/**
 * Resolves every item once, then writes all entries in one transaction. When
 * any words search is unsure, nothing is written and every searched item is
 * returned so the client can resend with food keys.
 */
export function logFood(deps: CrumbDeps, input: LogFoodInput): LogFoodOutput {
  const run = (): LogFoodOutput => {
    const when = deps.rules.resolve(input);
    const itemAssumed = input.items.map((_item, index) => ({
      index,
      assumed: when.assumed,
    }));
    const plans = input.items.map((item, index) =>
      planItem(deps, when, item, index),
    );
    const anyUnsure = plans.some(plan => plan.search?.kind === 'unsure');
    if (anyUnsure) {
      return {
        logged: false,
        entries: [],
        unsure: unsureOutput(plans),
        assumed: when.assumed,
        item_assumed: itemAssumed,
        days: [],
        notes: [],
        day: null,
      };
    }
    const written = writePlans(
      deps,
      when,
      plans,
      input.repeat_key === undefined,
    );
    return {
      logged: true,
      entries: written.entries,
      unsure: [],
      assumed: when.assumed,
      item_assumed: itemAssumed,
      days: written.entries.length === 0 ? [] : [written.day],
      notes: written.notes,
      day: written.day,
    };
  };
  return deps.repeatKeys.run(
    input.repeat_key,
    input,
    run,
    answer => answer.logged,
  );
}
