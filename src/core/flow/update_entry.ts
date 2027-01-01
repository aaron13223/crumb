/** @fileoverview `updateEntry`: correct or move one food or water entry. */
import type {Meal, Nutrients} from '../../schemas/common.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import type {
  DaySummary,
  LogEntry,
  UpdateEntryInput,
  UpdateEntryOutput,
} from '../../schemas/log.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {LogEntryPatch} from '../contracts/log.ts';
import {
  nutrientsForPortion,
  scaleNutrients,
  withNutrients,
} from '../nutrition/nutrients.ts';
import {normalizeText} from '../text/normalize.ts';
import type {CrumbDeps} from './flow_types.ts';
import {fillImageItem, setImageIds} from './image_links.ts';
import {
  foodFlags,
  isEstimateFood,
  overlayStated,
  requireFood,
  unknownUnitError,
  withKcalFlag,
  withStatedFlag,
  withEstimateFlag,
} from './food_entries.ts';
import {goBack} from './go_back.ts';
import {
  cannotScaleError,
  kcalFactor,
  scaleAmount,
  scaleFoodToKcal,
  scaleNutrientsToKcal,
  usualAmount,
} from './scale_to_kcal.ts';

interface Calculated {
  readonly grams: number | null;
  readonly nutrients: Nutrients;
}

function nutrientsPossible(
  food: FoodItem,
  grams: number | null,
  servings: number | null,
): boolean {
  if (food.basis === 'per_100g') return grams !== null;
  if (servings !== null) return true;
  return grams !== null && food.serving_grams !== null;
}

function tryFoodCalculation(
  deps: CrumbDeps,
  food: FoodItem,
  amount: number | null,
  unit: string | null,
  grams: number | null,
  words: string | undefined,
): Calculated | null {
  const portion = deps.portions.resolve({
    food,
    ...(words === undefined ? {} : {words}),
    ...(amount === null ? {} : {amount}),
    ...(unit === null ? {} : {unit}),
    ...(grams === null ? {} : {grams}),
  });
  if (!portion.known) return null;
  if (!nutrientsPossible(food, portion.grams, portion.servings)) return null;
  return {
    grams: portion.grams,
    nutrients: nutrientsForPortion(food, portion),
  };
}

function calculateFoodUpdate(
  deps: CrumbDeps,
  food: FoodItem | null,
  amount: number | null,
  unit: string | null,
  newGrams: number | null | undefined,
  oldGrams: number | null,
  words: string | undefined,
  canKeepGrams: boolean,
): Calculated | null {
  if (food === null) return null;
  if (newGrams !== undefined && newGrams !== null) {
    return tryFoodCalculation(deps, food, amount, unit, newGrams, words);
  }
  const direct = tryFoodCalculation(deps, food, amount, unit, null, words);
  if (direct !== null) return direct;
  if (canKeepGrams && newGrams === undefined && oldGrams !== null) {
    return tryFoodCalculation(deps, food, amount, unit, oldGrams, words);
  }
  return null;
}

function uniqueDays(oldDay: string, newDay: string): string[] {
  return oldDay === newDay ? [oldDay] : [oldDay, newDay];
}

function daySummaries(
  deps: CrumbDeps,
  oldDay: string,
  newDay: string,
): DaySummary[] {
  return uniqueDays(oldDay, newDay).map(day => deps.history.day(day));
}

/**
 * The new time of an entry. A sent time is exact. `null` gives the usual time.
 * A usual time also changes with the day or the meal of its entry.
 */
function newTime(
  deps: CrumbDeps,
  input: UpdateEntryInput,
  existing: {
    readonly food_day: string;
    readonly meal?: Meal;
    readonly time_assumed: boolean;
  },
): {eaten_at?: string; time_assumed?: boolean} {
  if (typeof input.eaten_at === 'string') {
    return {eaten_at: input.eaten_at, time_assumed: false};
  }
  const foodDay = input.food_day ?? existing.food_day;
  const meal = input.meal ?? existing.meal ?? null;
  const moved =
    foodDay !== existing.food_day || meal !== (existing.meal ?? null);
  if (input.eaten_at === undefined && !(existing.time_assumed && moved)) {
    return {};
  }
  return {
    eaten_at: deps.rules.usualTime(foodDay, meal),
    time_assumed: true,
  };
}

function updateWater(
  deps: CrumbDeps,
  input: UpdateEntryInput,
): UpdateEntryOutput {
  if (
    input.meal !== undefined ||
    input.food_key !== undefined ||
    input.name !== undefined ||
    input.grams !== undefined ||
    input.nutrients !== undefined ||
    input.scale_to_kcal !== undefined ||
    input.learn !== undefined
  ) {
    throw new CrumbError(
      'invalid_input',
      'A water entry only takes food_day, eaten_at, exact_words, amount and unit. Remove the food fields and meal.',
    );
  }
  if (input.estimate !== undefined) {
    throw new CrumbError(
      'invalid_input',
      'A water entry has no estimate mark. Remove estimate.',
    );
  }
  const existing = deps.water.get(input.id);
  const patch: {
    food_day?: string;
    eaten_at?: string;
    time_assumed?: boolean;
    ml?: number;
    exact_words?: string | null;
  } = newTime(deps, input, existing);
  if (input.food_day !== undefined) patch.food_day = input.food_day;
  if (input.exact_words !== undefined) patch.exact_words = input.exact_words;
  if (input.amount !== undefined) {
    patch.ml = deps.water.toMl(input.amount, input.unit ?? 'ml');
  }
  const updated = deps.water.update(input.id, patch, input.version);
  return {
    entry: null,
    water: updated,
    notes: [],
    days: daySummaries(deps, existing.food_day, updated.food_day),
  };
}

/**
 * The estimate mark after an edit without `estimate`. A different food decides.
 * With the same food, the mark of the entry stays.
 */
function estimateAfterEdit(
  existing: LogEntry,
  newFood: FoodItem | null,
): boolean {
  if (newFood !== null && newFood.food_key !== existing.food_key) {
    return isEstimateFood(newFood);
  }
  return existing.flags.includes('estimate');
}

/** The amount and the nutrients of an entry for a stated kcal. */
function scaledValues(
  deps: CrumbDeps,
  input: UpdateEntryInput,
  existing: LogEntry,
  newFood: FoodItem | null,
  kcal: number,
): {
  amount: number | null;
  unit: string | null;
  grams: number | null;
  nutrients: Nutrients;
} {
  if (
    input.amount !== undefined ||
    input.grams !== undefined ||
    input.nutrients !== undefined
  ) {
    throw new CrumbError(
      'invalid_input',
      'With scale_to_kcal, Crumb calculates the amount and the nutrients. Remove amount, grams and nutrients.',
    );
  }
  if (newFood !== null) {
    if (newFood.kind === 'meal') {
      throw cannotScaleError(
        newFood.name,
        'an entry cannot become a saved meal with a stated kcal',
      );
    }
    return scaleFoodToKcal({
      portions: deps.portions,
      food: newFood,
      kcal,
      unit: input.unit,
      words: existing.exact_words ?? undefined,
      action: 'update',
    });
  }
  if (input.unit !== undefined) {
    throw new CrumbError(
      'invalid_input',
      'To send unit with scale_to_kcal, also send food_key. Without food_key, the entry keeps its unit.',
    );
  }
  const factor = kcalFactor(existing, kcal);
  return {
    amount: scaleAmount(existing.amount, factor),
    unit: existing.unit,
    grams: scaleAmount(existing.grams, factor),
    nutrients: scaleNutrientsToKcal(existing.nutrients, factor, kcal),
  };
}

function updateFood(
  deps: CrumbDeps,
  input: UpdateEntryInput,
): UpdateEntryOutput {
  const existing = deps.log.get(input.id);
  if (existing.deleted) {
    throw new CrumbError(
      'deleted',
      `Log entry ${input.id} is deleted. Restore it before changing it.`,
    );
  }
  const stated = input.nutrients !== undefined;
  const newFood =
    input.food_key === undefined
      ? null
      : requireFood(deps.lookup, input.food_key);
  const words = existing.exact_words ?? undefined;
  const unitChanged = input.unit !== undefined && input.unit !== existing.unit;
  const calculationChanged =
    input.amount !== undefined ||
    unitChanged ||
    input.grams !== undefined ||
    input.food_key !== undefined;
  let nextGrams: number | null | undefined;
  let nextNutrients: Nutrients | undefined;
  let nextFlags: string[] | undefined;
  let nextSource: string | undefined;
  let nextAmount: number | null | undefined = input.amount;
  let nextUnit: string | null | undefined = input.unit;

  if (input.scale_to_kcal !== undefined) {
    const scaled = scaledValues(
      deps,
      input,
      existing,
      newFood,
      input.scale_to_kcal,
    );
    nextAmount = scaled.amount;
    nextUnit = scaled.unit;
    nextGrams = scaled.grams;
    nextNutrients = scaled.nutrients;
    nextFlags =
      newFood === null
        ? withStatedFlag(existing.flags, true)
        : foodFlags(newFood, true, nextNutrients);
    if (newFood !== null) nextSource = newFood.kind;
  } else if (!calculationChanged) {
    if (input.nutrients !== undefined) {
      nextNutrients = withNutrients(existing.nutrients, input.nutrients);
      nextFlags = withStatedFlag(existing.flags, true);
    }
  } else if (
    input.grams === null &&
    input.amount === undefined &&
    !unitChanged &&
    input.food_key === undefined
  ) {
    nextGrams = null;
    if (input.nutrients !== undefined) {
      nextNutrients = withNutrients(existing.nutrients, input.nutrients);
      nextFlags = withStatedFlag(existing.flags, true);
    }
  } else if (
    input.amount !== undefined &&
    input.grams === undefined &&
    input.food_key === undefined &&
    !unitChanged &&
    existing.amount !== null &&
    existing.amount > 0
  ) {
    const ratio = input.amount / existing.amount;
    nextGrams = existing.grams === null ? null : existing.grams * ratio;
    const scaled = scaleNutrients(existing.nutrients, ratio);
    nextNutrients = overlayStated(scaled, input.nutrients);
    nextFlags = withStatedFlag(existing.flags, stated);
  } else {
    const effectiveAmount = input.amount ?? existing.amount;
    const effectiveUnit = input.unit ?? existing.unit;
    const effectiveFood =
      newFood ??
      (existing.food_key === null ? null : deps.lookup.get(existing.food_key));
    const calculated = calculateFoodUpdate(
      deps,
      effectiveFood,
      effectiveAmount,
      effectiveUnit,
      input.grams,
      existing.grams,
      words,
      input.amount === undefined && !unitChanged,
    );
    if (calculated !== null) {
      nextGrams = calculated.grams;
      nextNutrients = overlayStated(calculated.nutrients, input.nutrients);
      if (newFood !== null) {
        nextSource = newFood.kind;
        nextFlags = foodFlags(newFood, stated, nextNutrients);
      } else {
        nextFlags = withStatedFlag(existing.flags, stated);
      }
    } else if (
      input.grams !== undefined &&
      input.grams !== null &&
      existing.grams !== null &&
      existing.grams > 0
    ) {
      const ratio = input.grams / existing.grams;
      nextGrams = input.grams;
      nextNutrients = overlayStated(
        scaleNutrients(existing.nutrients, ratio),
        input.nutrients,
      );
      nextFlags = withStatedFlag(existing.flags, stated);
    } else if (stated) {
      nextGrams = input.grams === undefined ? undefined : input.grams;
      nextNutrients = withNutrients(existing.nutrients, input.nutrients ?? {});
      if (newFood !== null) {
        nextSource = newFood.kind;
        nextFlags = foodFlags(newFood, true, nextNutrients);
      } else {
        nextFlags = withStatedFlag(existing.flags, true);
      }
    } else {
      throw unknownUnitError(
        effectiveFood,
        input.unit ?? effectiveUnit,
        'update',
      );
    }
  }

  const exactWords =
    input.exact_words === undefined ? existing.exact_words : input.exact_words;
  if (input.learn === true) {
    if (input.food_key === undefined) {
      throw new CrumbError(
        'invalid_input',
        'To use learn, send the new food_key with learn=true.',
      );
    }
    if (exactWords === null || normalizeText(exactWords) === '') {
      throw new CrumbError(
        'invalid_input',
        'To use learn, the entry must have exact_words. Send exact_words with the update.',
      );
    }
  }

  const patch: {-readonly [K in keyof LogEntryPatch]: LogEntryPatch[K]} =
    newTime(deps, input, existing);
  if (input.food_day !== undefined) patch.food_day = input.food_day;
  if (input.meal !== undefined) patch.meal = input.meal;
  if (input.name !== undefined) {
    patch.name = input.name;
  } else if (newFood !== null) {
    patch.name = newFood.name;
  }
  if (nextAmount !== undefined) patch.amount = nextAmount;
  if (nextUnit !== undefined) patch.unit = nextUnit;
  if (input.exact_words !== undefined) patch.exact_words = input.exact_words;
  if (input.food_key !== undefined) patch.food_key = input.food_key;
  if (nextGrams !== undefined) patch.grams = nextGrams;
  if (nextNutrients !== undefined) patch.nutrients = nextNutrients;
  if (nextSource !== undefined) patch.source = nextSource;
  if (nextFlags !== undefined || input.estimate !== undefined) {
    const flags = withEstimateFlag(
      nextFlags ?? existing.flags,
      input.estimate ?? estimateAfterEdit(existing, newFood),
    );
    patch.flags = withKcalFlag(flags, nextNutrients ?? existing.nutrients);
  }

  const updated = deps.log.update(input.id, patch, input.version);
  if (input.learn === true && input.food_key !== undefined) {
    deps.learned.learn({
      words: exactWords ?? '',
      food_key: input.food_key,
      ...(input.scale_to_kcal === undefined
        ? {amount: updated.amount, unit: updated.unit}
        : usualAmount(deps.learned, exactWords ?? '', input.food_key)),
      corrected: true,
    });
  }
  return {
    entry: updated,
    water: null,
    notes: [],
    days: daySummaries(deps, existing.food_day, updated.food_day),
  };
}

/** Corrects or moves one entry, using RepeatKeys when asked. */
export function updateEntry(
  deps: CrumbDeps,
  input: UpdateEntryInput,
): UpdateEntryOutput {
  if (input.id.startsWith('water:') && input.image_ids !== undefined) {
    throw new CrumbError(
      'invalid_input',
      'Water entries have no images. Remove image_ids or use a food entry ID.',
    );
  }
  return deps.repeatKeys.run('update_entry', input.repeat_key, input, () =>
    deps.atomic(() => {
      if (input.to_version !== undefined) {
        return goBack(deps, input, input.to_version);
      }
      const output = input.id.startsWith('water:')
        ? updateWater(deps, input)
        : updateFood(deps, input);
      if (output.entry !== null) {
        setImageIds(deps, output.entry.id, input.image_ids);
        return {...output, entry: fillImageItem(deps, output.entry)};
      }
      return output;
    }),
  );
}
