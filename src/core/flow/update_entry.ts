/** @fileoverview `updateEntry`: correct or move one food or water entry. */
import type {Nutrients} from '../../schemas/common.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import type {
  DaySummary,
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
  overlayStated,
  requireFood,
  unknownUnitError,
  withStatedFlag,
} from './food_entries.ts';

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
    input.learn !== undefined
  ) {
    throw new CrumbError(
      'invalid_input',
      'A water entry only takes food_day, eaten_at, exact_words, amount and unit. Remove the food fields and meal.',
    );
  }
  const existing = deps.water.get(input.id);
  const patch: {
    food_day?: string;
    eaten_at?: string | null;
    ml?: number;
    exact_words?: string | null;
  } = {};
  if (input.food_day !== undefined) patch.food_day = input.food_day;
  if (input.eaten_at !== undefined) patch.eaten_at = input.eaten_at;
  if (input.exact_words !== undefined) patch.exact_words = input.exact_words;
  if (input.amount !== undefined) {
    patch.ml = deps.water.toMl(input.amount, input.unit ?? 'ml');
  }
  const updated = deps.water.update(input.id, patch);
  return {
    entry: null,
    water: updated,
    notes: [],
    days: daySummaries(deps, existing.food_day, updated.food_day),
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

  if (!calculationChanged) {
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
        nextFlags = foodFlags(newFood, stated);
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
        nextFlags = foodFlags(newFood, true);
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

  const patch: {-readonly [K in keyof LogEntryPatch]: LogEntryPatch[K]} = {};
  if (input.food_day !== undefined) patch.food_day = input.food_day;
  if (input.eaten_at !== undefined) patch.eaten_at = input.eaten_at;
  if (input.meal !== undefined) patch.meal = input.meal;
  if (input.name !== undefined) {
    patch.name = input.name;
  } else if (newFood !== null) {
    patch.name = newFood.name;
  }
  if (input.amount !== undefined) patch.amount = input.amount;
  if (input.unit !== undefined) patch.unit = input.unit;
  if (input.exact_words !== undefined) patch.exact_words = input.exact_words;
  if (input.food_key !== undefined) patch.food_key = input.food_key;
  if (nextGrams !== undefined) patch.grams = nextGrams;
  if (nextNutrients !== undefined) patch.nutrients = nextNutrients;
  if (nextSource !== undefined) patch.source = nextSource;
  if (nextFlags !== undefined) patch.flags = nextFlags;

  const updated = deps.log.update(input.id, patch);
  if (input.learn === true && input.food_key !== undefined) {
    deps.learned.learn({
      words: exactWords ?? '',
      food_key: input.food_key,
      amount: updated.amount,
      unit: updated.unit,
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
  return deps.repeatKeys.run(input.repeat_key, input, () =>
    deps.atomic(() => {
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
