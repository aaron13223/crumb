/** @fileoverview Small shared rules for turning foods into log entries. */
import type {Meal, Nutrients, NutrientsInput} from '../../schemas/common.ts';
import type {FoodItem, Portion} from '../../schemas/foods.ts';
import type {LogItem} from '../../schemas/log.ts';
import type {NewLogEntry} from '../contracts/log.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {FoodLookup} from '../contracts/food_lookup.ts';
import {
  INCOMPLETE_NUTRITION,
  isIncompleteValue,
  withNutrients,
} from '../nutrition/nutrients.ts';
import {normalizeText, singular, wordsOf} from '../text/normalize.ts';

/** Day, time and meal shared by every entry of one call. */
export interface EntryWhen {
  readonly food_day: string;
  readonly eaten_at: string | null;
  /** True if `eaten_at` is the usual time of the meal. */
  readonly time_assumed?: boolean;
  readonly meal: Meal;
}

/** Reads a food for a log or update. Unknown, blocked and deleted are errors. */
export function requireFood(lookup: FoodLookup, foodKey: string): FoodItem {
  const food = lookup.get(foodKey);
  if (food === null) {
    throw new CrumbError(
      'not_found',
      `Food ${foodKey} was not found. Check the food_key or search for it.`,
    );
  }
  if (food.flags.includes('blocked')) {
    throw new CrumbError(
      'invalid_input',
      `Food "${food.name}" (${foodKey}) is blocked. Choose another food.`,
    );
  }
  if (food.flags.includes('deleted')) {
    throw new CrumbError(
      'deleted',
      `Food "${food.name}" (${foodKey}) is deleted. Restore it before using it.`,
    );
  }
  return food;
}

/** The saved meal ID of a log entry, or null for other foods. */
export function loggedFromOf(food: FoodItem | null): string | null {
  return food !== null && food.kind === 'meal' ? food.food_key : null;
}

/**
 * Makes `incomplete_nutrition` agree with the kcal of the entry. The entry can
 * differ from its food, because the user can change ingredients or state kcal.
 * If the kcal is not known, the flags stay.
 */
export function withKcalFlag(
  flags: readonly string[],
  nutrients: Nutrients,
): string[] {
  if (nutrients.kcal === null) return [...flags];
  const others = flags.filter(flag => flag !== INCOMPLETE_NUTRITION);
  return isIncompleteValue(nutrients, 'kcal')
    ? [...others, INCOMPLETE_NUTRITION]
    : others;
}

/**
 * Flags of an entry: those of its food, its estimate marker and the stated
 * marker, without repeats. `nutrients` are the final values of the entry.
 */
export function foodFlags(
  food: FoodItem | null,
  stated: boolean,
  nutrients: Nutrients,
): string[] {
  const flags: string[] = [];
  const add = (flag: string): void => {
    if (!flags.includes(flag)) flags.push(flag);
  };
  if (food !== null) {
    for (const flag of food.flags) add(flag);
    if (food.estimate) add('estimate');
  }
  if (stated) add('stated');
  return withKcalFlag(flags, nutrients);
}

/** True if a log of this food gets the estimate mark. */
export function isEstimateFood(food: FoodItem): boolean {
  return food.estimate || food.flags.includes('estimate');
}

/** Sets or removes the estimate mark. The other flags stay. */
export function withEstimateFlag(
  flags: readonly string[],
  estimate: boolean,
): string[] {
  if (!estimate) return flags.filter(flag => flag !== 'estimate');
  return flags.includes('estimate') ? [...flags] : [...flags, 'estimate'];
}

/** Adds the stated marker to flags that already exist. */
export function withStatedFlag(
  flags: readonly string[],
  stated: boolean,
): string[] {
  const result = [...flags];
  if (stated && !result.includes('stated')) result.push('stated');
  return result;
}

/** Stated fields win field by field. The rest of the calculated values stay. */
export function overlayStated(
  base: Nutrients,
  input: NutrientsInput | undefined,
): Nutrients {
  return withNutrients(base, input ?? {});
}

/** The note added when a write can be a duplicate of an entry. */
export function duplicateNote(id: string): string {
  return `Possible duplicate of ${id}`;
}

/** Units that make sense for a food, for an unknown_unit message. */
export function knownUnits(food: FoodItem): string[] {
  const units: string[] = [];
  const add = (unit: string): void => {
    if (!units.includes(unit)) units.push(unit);
  };
  if (food.basis === 'per_100g') add('g');
  for (const weight of food.serving_weights) add(weight.unit);
  if (food.serving_grams !== null) add('serving');
  if (
    food.basis === 'per_serving' ||
    food.kind === 'recipe' ||
    food.kind === 'meal'
  ) {
    add('serving');
  }
  if (units.length === 0) add('serving');
  return units;
}

/** The unknown_unit error shared by logFood and updateEntry. */
export function unknownUnitError(
  food: FoodItem | null,
  unit: string | null,
  action: 'log' | 'update',
): CrumbError {
  const units = food === null ? [] : knownUnits(food);
  const wanted = unit === null ? 'the amount' : `the unit "${unit}"`;
  const label = food === null ? 'this food' : `"${food.name}"`;
  const known =
    units.length === 0 ? '' : ` Known units for ${label}: ${units.join(', ')}.`;
  const advice =
    action === 'update'
      ? ' Send grams or nutrients to calculate the entry.'
      : ' Send a known unit, grams, or nutrients.';
  return new CrumbError(
    'unknown_unit',
    `Cannot resolve ${wanted} for ${label}.${known}${advice}`,
    {known_units: units},
  );
}

/** True for absent, serving or portion units. */
export function isServingUnit(unit: string | undefined): boolean {
  if (unit === undefined) return true;
  const key = wordsOf(normalizeText(unit)).map(singular).join(' ');
  return key === 'serving' || key === 'serve' || key === 'portion';
}

/** An exact_words value: the sent value, else the searched words, else null. */
export function exactWordsOf(item: LogItem): string | null {
  return item.exact_words ?? item.words ?? null;
}

/** Creates the full entry value for one food and portion. */
export function entryFromFood(options: {
  readonly when: EntryWhen;
  readonly food: FoodItem;
  readonly portion: Portion;
  readonly nutrients: Nutrients;
  readonly item: LogItem;
  readonly stated: boolean;
  readonly name?: string;
  readonly source?: string;
  readonly amount?: number | null;
  readonly unit?: string | null;
}): NewLogEntry {
  const {when, food, portion, item, stated} = options;
  const nutrients = overlayStated(options.nutrients, item.nutrients);
  return {
    food_day: when.food_day,
    eaten_at: when.eaten_at,
    meal: when.meal,
    name: options.name ?? food.name,
    amount:
      options.amount === undefined ? (item.amount ?? null) : options.amount,
    unit: options.unit === undefined ? (item.unit ?? null) : options.unit,
    grams: portion.grams,
    nutrients,
    food_key: food.food_key,
    source: options.source ?? food.kind,
    exact_words: exactWordsOf(item),
    flags: foodFlags(food, stated, nutrients),
    logged_from: loggedFromOf(food),
  };
}
