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
import {nutrientsForPortion, unknownNutrients} from '../nutrition/nutrients.ts';
import {isEstimateFood} from '../nutrition/estimate.ts';
import {normalizeText} from '../text/normalize.ts';
import {amountAfter, changeQuantity} from '../portions/change_quantity.ts';
import {unknownUnitError} from '../portions/unknown_unit.ts';
import type {CrumbDeps} from './flow_types.ts';
import {fillImageItem, setImageIds} from './image_links.ts';
import {
  foodFlags,
  overlayStated,
  requireFood,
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

/** The values that an edit changes. An absent value stays. */
type NewValues = Pick<
  LogEntryPatch,
  'amount' | 'unit' | 'grams' | 'nutrients' | 'flags' | 'source'
>;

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
function valuesForKcal(
  deps: CrumbDeps,
  input: UpdateEntryInput,
  existing: LogEntry,
  newFood: FoodItem | null,
  kcal: number,
): NewValues {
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
    const scaled = scaleFoodToKcal({
      portions: deps.portions,
      food: newFood,
      kcal,
      unit: input.unit,
      words: existing.exact_words ?? undefined,
      action: 'update',
    });
    return {
      ...scaled,
      flags: foodFlags(newFood, true, scaled.nutrients),
      source: newFood.kind,
    };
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
    flags: withStatedFlag(existing.flags, true),
  };
}

/**
 * The values of an entry for the food of a sent `food_key`. Crumb calculates
 * them from that food, also if the key is the same.
 */
function valuesFromFood(
  deps: CrumbDeps,
  input: UpdateEntryInput,
  existing: LogEntry,
  food: FoodItem,
): NewValues {
  const amount = amountAfter(existing, input);
  const unit = input.unit ?? existing.unit;
  // The old grams help only if the amount and the unit stay.
  const keepsQuantity =
    input.amount === undefined &&
    (input.unit === undefined || input.unit === existing.unit);
  const gramsToTry =
    input.grams === undefined && keepsQuantity
      ? [null, existing.grams]
      : [input.grams ?? null];
  const stated = input.nutrients !== undefined;
  const fromFood = (grams: number | null, nutrients: Nutrients): NewValues => ({
    amount,
    unit,
    grams,
    nutrients,
    flags: foodFlags(food, stated, nutrients),
    source: food.kind,
  });

  for (const grams of gramsToTry) {
    const portion = deps.portions.resolve({
      food,
      words: existing.exact_words ?? undefined,
      amount: amount ?? undefined,
      unit: unit ?? undefined,
      grams: grams ?? undefined,
    });
    // Values for one serving also apply without servings, if both weights exist.
    const isPossible =
      food.basis === 'per_100g'
        ? portion.grams !== null
        : portion.servings !== null ||
          (portion.grams !== null && food.serving_grams !== null);
    if (portion.known && isPossible) {
      return fromFood(
        portion.grams,
        overlayStated(nutrientsForPortion(food, portion), input.nutrients),
      );
    }
  }
  // The values of the old food do not apply to this food.
  if (stated) {
    return fromFood(
      input.grams ?? null,
      overlayStated(unknownNutrients(), input.nutrients),
    );
  }
  throw unknownUnitError(food, unit, 'update');
}

/** The new values of the quantity, the nutrients and the flags of an entry. */
function newValues(
  deps: CrumbDeps,
  input: UpdateEntryInput,
  existing: LogEntry,
  newFood: FoodItem | null,
): NewValues {
  if (input.scale_to_kcal !== undefined) {
    return valuesForKcal(deps, input, existing, newFood, input.scale_to_kcal);
  }
  if (newFood !== null) {
    return valuesFromFood(deps, input, existing, newFood);
  }
  if (
    input.amount === undefined &&
    input.unit === undefined &&
    input.grams === undefined &&
    input.nutrients === undefined
  ) {
    return {};
  }
  const quantity = changeQuantity({
    portions: deps.portions,
    food:
      existing.food_key === null ? null : deps.lookup.get(existing.food_key),
    name: existing.name,
    words: existing.exact_words ?? undefined,
    old: existing,
    change: input,
  });
  return {
    ...quantity,
    flags: withStatedFlag(existing.flags, input.nutrients !== undefined),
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
  const newFood =
    input.food_key === undefined
      ? null
      : requireFood(deps.lookup, input.food_key);
  const values = newValues(deps, input, existing, newFood);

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
  if (input.exact_words !== undefined) patch.exact_words = input.exact_words;
  if (input.food_key !== undefined) patch.food_key = input.food_key;
  Object.assign(patch, values);
  if (values.flags !== undefined || input.estimate !== undefined) {
    const flags = withEstimateFlag(
      values.flags ?? existing.flags,
      input.estimate ?? estimateAfterEdit(existing, newFood),
    );
    patch.flags = withKcalFlag(flags, values.nutrients ?? existing.nutrients);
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
