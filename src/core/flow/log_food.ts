/** @fileoverview `logFood`: resolve every item, then write all or none. */
import type {Meal, Nutrients} from '../../schemas/common.ts';
import type {FoodCandidate, FoodItem} from '../../schemas/foods.ts';
import type {
  Assumed,
  DaySummary,
  LogEntry,
  LogFoodInput,
  LogFoodOutput,
  LogItem,
} from '../../schemas/log.ts';
import type {
  NewLogEntry,
  ResolvedDay,
  ResolvedWhen,
  WhenInput,
} from '../contracts/log.ts';
import type {RecipeLogRequest} from '../contracts/items.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {SearchResult} from '../contracts/food_lookup.ts';
import {nutrientsForPortion, unknownNutrients} from '../nutrition/nutrients.ts';
import {newId} from '../db/ids.ts';
import {madeBy} from '../log/made_by.ts';
import {withItemPosition} from './item_position.ts';
import {normalizeText} from '../text/normalize.ts';
import {unknownUnitError} from '../portions/unknown_unit.ts';
import type {CrumbDeps} from './flow_types.ts';
import {fillImages, mergeImageIds} from './image_links.ts';
import type {EntryWhen} from './food_entries.ts';
import {
  cannotScaleError,
  kcalFactor,
  scaleFoodToKcal,
  usualAmount,
} from './scale_to_kcal.ts';
import {
  duplicateNote,
  entryFromFood,
  exactWordsOf,
  foodFlags,
  isServingUnit,
  loggedFromOf,
  overlayStated,
  requireFood,
  withEstimateFlag,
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
      readonly result: SearchResult;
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

interface ResolvedItem {
  readonly item: LogItem;
  readonly when: EntryWhen;
  readonly assumed: Assumed;
}

interface ResolvedItems {
  readonly items: ResolvedItem[];
  readonly callAssumed: Assumed;
  readonly callDay: string | null;
}

function hasOwnDayOrTime(item: LogItem): boolean {
  return item.food_day !== undefined || item.eaten_at !== undefined;
}

function whenFieldsOf(source: WhenInput): WhenInput {
  return {
    ...(source.food_day === undefined ? {} : {food_day: source.food_day}),
    ...(source.eaten_at === undefined ? {} : {eaten_at: source.eaten_at}),
    ...(source.meal === undefined ? {} : {meal: source.meal}),
  };
}

function ownWhenKey(item: LogItem): string {
  return JSON.stringify([
    item.food_day ?? null,
    item.eaten_at ?? null,
    item.meal ?? null,
  ]);
}

function resolveOwnWhen(
  deps: CrumbDeps,
  item: LogItem,
  index: number,
  cache: Map<string, ResolvedWhen>,
): ResolvedWhen {
  const key = ownWhenKey(item);
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const resolved = withItemPosition(index, () =>
    deps.rules.resolve(whenFieldsOf(item)),
  );
  cache.set(key, resolved);
  return resolved;
}

function entryWhenOf(when: ResolvedWhen): EntryWhen {
  return {
    food_day: when.food_day,
    eaten_at: when.eaten_at,
    time_assumed: when.time_assumed === true,
    meal: when.meal,
  };
}

function withTimeAssumed(assumed: Assumed): Assumed {
  return assumed.includes('eaten_at') ? assumed : [...assumed, 'eaten_at'];
}

function resolveItemWhens(deps: CrumbDeps, input: LogFoodInput): ResolvedItems {
  const cache = new Map<string, ResolvedWhen>();
  const usesCall = input.items.some(item => !hasOwnDayOrTime(item));
  if (!usesCall) {
    return {
      items: input.items.map((item, index) => {
        const resolved = resolveOwnWhen(deps, item, index, cache);
        return {
          item,
          when: entryWhenOf(resolved),
          assumed: resolved.assumed,
        };
      }),
      callAssumed: [],
      callDay: null,
    };
  }

  const callInput = whenFieldsOf(input);
  const firstCallIndex = input.items.findIndex(item => !hasOwnDayOrTime(item));
  const firstNeedsCallMeal = input.items.findIndex(
    item => !hasOwnDayOrTime(item) && item.meal === undefined,
  );
  const needsCallMeal = input.meal === undefined && firstNeedsCallMeal !== -1;
  let callDay: ResolvedDay;
  let callFull: ResolvedWhen | null = null;
  if (needsCallMeal) {
    callFull = withItemPosition(firstNeedsCallMeal, () =>
      deps.rules.resolve(callInput),
    );
    callDay = {
      food_day: callFull.food_day,
      eaten_at: callFull.eaten_at,
      assumed: callFull.assumed.filter(value => value !== 'meal'),
    };
  } else {
    callDay = withItemPosition(firstCallIndex, () =>
      deps.rules.resolveDay(callInput),
    );
  }

  let usedUsualTime = false;
  const items = input.items.map((item, index) => {
    if (hasOwnDayOrTime(item)) {
      const resolved = resolveOwnWhen(deps, item, index, cache);
      return {
        item,
        when: entryWhenOf(resolved),
        assumed: resolved.assumed,
      };
    }
    const meal = item.meal ?? input.meal ?? callFull?.meal;
    if (meal === undefined) {
      throw new CrumbError(
        'meal_required',
        `items[${index}]: There is no time for ${callDay.food_day}, so the meal cannot be assumed. ` +
          'Send meal (breakfast, lunch, snack or dinner) or eaten_at.',
      );
    }
    const fromCallMeal = item.meal === undefined && input.meal === undefined;
    const assumed =
      fromCallMeal && callFull !== null ? callFull.assumed : callDay.assumed;
    if (callDay.eaten_at !== null) {
      return {
        item,
        when: {
          food_day: callDay.food_day,
          eaten_at: callDay.eaten_at,
          meal,
        },
        assumed,
      };
    }
    usedUsualTime = true;
    return {
      item,
      when: {
        food_day: callDay.food_day,
        eaten_at: deps.rules.usualTime(callDay.food_day, meal),
        time_assumed: true,
        meal,
      },
      assumed: withTimeAssumed(assumed),
    };
  });
  const callAssumed = callFull === null ? callDay.assumed : callFull.assumed;
  return {
    items,
    callAssumed: usedUsualTime ? withTimeAssumed(callAssumed) : callAssumed,
    callDay: callDay.food_day,
  };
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
  const nutrients = overlayStated(base, item.nutrients);
  return [
    {
      food_day: when.food_day,
      eaten_at: when.eaten_at,
      meal: when.meal,
      name,
      amount: item.amount ?? null,
      unit: item.unit ?? null,
      grams,
      nutrients,
      food_key: food?.food_key ?? null,
      source: 'stated',
      exact_words: exactWordsOf(item),
      flags: foodFlags(food, true, nutrients),
      logged_from: loggedFromOf(food),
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
  const nutrients = overlayStated(result.nutrition.nutrients, item.nutrients);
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
        nutrients,
        food_key: food.food_key,
        source: food.kind,
        exact_words: exactWordsOf(item),
        flags: foodFlags(
          // The changes can remove or add an estimated line.
          {...food, estimate: result.estimate},
          item.nutrients !== undefined,
          nutrients,
        ),
        logged_from: loggedFromOf(food),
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
      // Each entry has the mark of its own line, not of the full meal.
      flags: foodFlags(
        {...food, estimate: line.estimate},
        false,
        line.nutrients,
      ),
      logged_from: loggedFromOf(food),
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

function refusePlainWater(deps: CrumbDeps, words: string): void {
  if (!deps.water.isPlainWater(words)) return;
  throw new CrumbError(
    'use_log_water',
    'Plain water is logged with the log_water tool, not log_food. Send the amount and unit to log_water.',
    {tool: 'log_water'},
  );
}

/** Learns the name, but not the amount: a stated kcal is for one time. */
function learnWithoutAmount(
  deps: CrumbDeps,
  item: LogItem,
  foodKey: string,
  corrected: boolean,
): LearnRequest | null {
  const learn = learnIfNamed(item, foodKey, corrected);
  if (learn === null) return null;
  return {...learn, ...usualAmount(deps.learned, learn.words, foodKey)};
}

function scaledMealEntries(
  deps: CrumbDeps,
  when: EntryWhen,
  item: LogItem,
  food: FoodItem,
  kcal: number,
): NewLogEntry[] {
  const lines = deps.meals.forLog(food.food_key, undefined, 1);
  const unknown = lines.find(line => line.nutrients.kcal === null);
  if (unknown !== undefined) {
    throw cannotScaleError(food.name, `"${unknown.name}" has no kcal value`);
  }
  const factor = kcalFactor(food, kcal);
  return mealPlan(deps, when, {...item, amount: factor}, food, false).entries;
}

function scaledEntries(
  deps: CrumbDeps,
  when: EntryWhen,
  item: LogItem,
  food: FoodItem,
  kcal: number,
): NewLogEntry[] {
  if (food.kind === 'meal') {
    return scaledMealEntries(deps, when, item, food, kcal);
  }
  const scaled = scaleFoodToKcal({
    portions: deps.portions,
    food,
    kcal,
    unit: item.unit,
    words: item.words,
    action: 'log',
  });
  return [
    {
      food_day: when.food_day,
      eaten_at: when.eaten_at,
      meal: when.meal,
      name: item.name ?? food.name,
      amount: scaled.amount,
      unit: scaled.unit,
      grams: scaled.grams,
      nutrients: scaled.nutrients,
      food_key: food.food_key,
      source: food.kind,
      exact_words: exactWordsOf(item),
      flags: foodFlags(food, true, scaled.nutrients),
      logged_from: loggedFromOf(food),
    },
  ];
}

/** Plans an item with `scale_to_kcal`. */
function scaledPlan(
  deps: CrumbDeps,
  when: EntryWhen,
  item: LogItem,
  index: number,
  kcal: number,
): ItemPlan {
  if (
    item.amount !== undefined ||
    item.grams !== undefined ||
    item.nutrients !== undefined ||
    item.changes !== undefined
  ) {
    throw new CrumbError(
      'invalid_input',
      'With scale_to_kcal, Crumb calculates the amount and the nutrients. Remove amount, grams, nutrients and changes.',
    );
  }
  if (item.food_key !== undefined) {
    const food = requireFood(deps.lookup, item.food_key);
    return {
      entries: scaledEntries(deps, when, item, food, kcal),
      learn: learnWithoutAmount(
        deps,
        item,
        food.food_key,
        item.words !== undefined,
      ),
      search: null,
    };
  }
  if (item.words === undefined) {
    throw new CrumbError(
      'invalid_input',
      'scale_to_kcal must have a food_key or words. For a different food, send name and nutrients.',
    );
  }
  const words = item.words;
  refusePlainWater(deps, words);
  const result = deps.search.search({
    query: words,
    ...(item.unit === undefined ? {} : {unit: item.unit}),
    limit: 5,
  });
  const candidate = result.candidates[0];
  if (!result.sure || candidate === undefined) {
    return {
      entries: [],
      learn: null,
      search: {kind: 'unsure', index, words, result},
    };
  }
  return {
    entries: scaledEntries(deps, when, item, candidate.food, kcal),
    learn: learnWithoutAmount(deps, item, candidate.food.food_key, false),
    search: {kind: 'sure', index, words, candidate},
  };
}

function wordsPlan(
  deps: CrumbDeps,
  when: EntryWhen,
  item: LogItem,
  index: number,
): ItemPlan {
  const words = item.words ?? '';
  refusePlainWater(deps, words);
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

function resolvePlan(
  deps: CrumbDeps,
  when: EntryWhen,
  item: LogItem,
  index: number,
): ItemPlan {
  const plan = planOfKind(deps, when, item, index);
  if (when.time_assumed !== true) return plan;
  return {
    ...plan,
    entries: plan.entries.map(entry => ({...entry, time_assumed: true})),
  };
}

function planOfKind(
  deps: CrumbDeps,
  when: EntryWhen,
  item: LogItem,
  index: number,
): ItemPlan {
  if (item.scale_to_kcal !== undefined) {
    return scaledPlan(deps, when, item, index, item.scale_to_kcal);
  }
  if (item.food_key !== undefined) {
    return keyItemPlan(deps, when, item, item.food_key);
  }
  if (item.words !== undefined) {
    return wordsPlan(deps, when, item, index);
  }
  return namePlan(when, item);
}

/** Resolves one item. A later backfill step calls this function. */
export function planItem(
  deps: CrumbDeps,
  when: EntryWhen,
  item: LogItem,
  index: number,
): ItemPlan {
  const plan = resolvePlan(deps, when, item, index);
  const {estimate} = item;
  if (estimate === undefined) return plan;
  // A sent value wins over the mark of the food, in each entry of the item.
  return {
    ...plan,
    entries: plan.entries.map(entry => ({
      ...entry,
      flags: withEstimateFlag(entry.flags, estimate),
    })),
  };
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

/** The images of each item: its own first, then those of the call. */
function imageIdsOf(input: LogFoodInput): string[][] {
  return input.items.map((item, index) => {
    const ids = mergeImageIds(item.image_ids ?? [], input.image_ids ?? []);
    if (ids.length > 10) {
      throw new CrumbError(
        'invalid_input',
        `items[${index}]: An entry can have at most 10 images. Remove image IDs from the item or the call.`,
      );
    }
    return ids;
  });
}

/** `entries` has the entries of all plans, in order. */
function linkImages(
  deps: CrumbDeps,
  plans: readonly ItemPlan[],
  entries: readonly LogEntry[],
  imageIds: readonly string[][],
): void {
  const idsOfEntries = plans.flatMap((plan, index) =>
    plan.entries.map(() => imageIds[index] ?? []),
  );
  entries.forEach((entry, index) => {
    const ids = idsOfEntries[index] ?? [];
    if (ids.length > 0) deps.images.setLinks(entry.id, ids);
  });
}

function writePlans(
  deps: CrumbDeps,
  plans: readonly ItemPlan[],
  allowDuplicateNotes: boolean,
): {
  entries: LogEntry[];
  notes: string[];
  days: DaySummary[];
} {
  const newEntries = plans.flatMap(plan => plan.entries);
  const notes = allowDuplicateNotes ? duplicateNotes(deps, newEntries) : [];
  const entries = deps.log.add(newEntries);
  for (const plan of plans) {
    if (plan.learn !== null) deps.learned.learn(plan.learn);
  }
  const foodDays = [...new Set(entries.map(entry => entry.food_day))].sort();
  return {
    entries,
    notes,
    days: foodDays.map(foodDay => deps.history.day(foodDay)),
  };
}

/**
 * The fields that the call gives: one log group for each item, and `made_by`
 * with the position of the item.
 */
function withCallFields(
  plans: readonly ItemPlan[],
  repeatKey: string | undefined,
): ItemPlan[] {
  return plans.map((plan, index) => {
    if (plan.entries.length === 0) return plan;
    const logGroup = newId('group');
    const made = madeBy(repeatKey, index);
    return {
      ...plan,
      entries: plan.entries.map(entry => ({
        ...entry,
        log_group: logGroup,
        made_by: made,
      })),
    };
  });
}

function legacyCallDay(
  deps: CrumbDeps,
  input: LogFoodInput,
  resolvedCallDay: string | null,
): string {
  if (resolvedCallDay !== null) return resolvedCallDay;
  if (input.food_day !== undefined) return input.food_day;
  if (input.eaten_at !== undefined) {
    return deps.rules.resolveDay({eaten_at: input.eaten_at}).food_day;
  }
  return deps.rules.today();
}

function selectDay(
  deps: CrumbDeps,
  input: LogFoodInput,
  resolvedCallDay: string | null,
  days: readonly DaySummary[],
): DaySummary | null {
  if (days.length === 0) return null;
  const callDay = legacyCallDay(deps, input, resolvedCallDay);
  return (
    days.find(day => day.food_day === callDay) ?? days[days.length - 1] ?? null
  );
}

/**
 * Resolves every item once, then writes all entries in one transaction. When
 * any words search is unsure, nothing is written and every searched item is
 * returned so the client can resend with food keys.
 */
export function logFood(deps: CrumbDeps, input: LogFoodInput): LogFoodOutput {
  const run = (): LogFoodOutput => {
    const imageIds = imageIdsOf(input);
    const resolved = resolveItemWhens(deps, input);
    const itemAssumed = resolved.items.map((item, index) => ({
      index,
      assumed: item.assumed,
    }));
    const plans = resolved.items.map((item, index) =>
      withItemPosition(index, () =>
        planItem(deps, item.when, item.item, index),
      ),
    );
    const anyUnsure = plans.some(plan => plan.search?.kind === 'unsure');
    if (anyUnsure) {
      return {
        logged: false,
        entries: [],
        unsure: unsureOutput(plans),
        assumed: resolved.callAssumed,
        item_assumed: itemAssumed,
        days: [],
        notes: [],
        day: null,
      };
    }
    const grouped = withCallFields(plans, input.repeat_key);
    const written = deps.atomic(() => {
      const result = writePlans(deps, grouped, input.repeat_key === undefined);
      linkImages(deps, grouped, result.entries, imageIds);
      return {...result, entries: fillImages(deps, result.entries)};
    });
    return {
      logged: true,
      entries: written.entries,
      unsure: [],
      assumed: resolved.callAssumed,
      item_assumed: itemAssumed,
      days: written.days,
      notes: written.notes,
      day: selectDay(deps, input, resolved.callDay, written.days),
    };
  };
  return deps.repeatKeys.run(
    'log_food',
    input.repeat_key,
    input,
    run,
    answer => answer.logged,
  );
}
