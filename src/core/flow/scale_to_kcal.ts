/** @fileoverview The amount and all nutrients of a food for a stated kcal. */
import type {Nutrients} from '../../schemas/common.ts';
import type {FoodItem, Portion} from '../../schemas/foods.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {LearnedNames, PortionService} from '../contracts/food_lookup.ts';
import {scaleNutrients} from '../nutrition/nutrients.ts';
import {unknownUnitError} from './food_entries.ts';

/** The flag of a recipe that has an ingredient without a kcal value. */
const INCOMPLETE = 'incomplete_nutrition';

/** A food or an entry, scaled to a stated kcal. */
export interface ScaledFood {
  readonly amount: number;
  readonly unit: string;
  readonly grams: number | null;
  readonly nutrients: Nutrients;
}

/**
 * The usual amount to keep with a learned name. An amount from a stated kcal
 * is for one time only, so it does not become the usual amount.
 */
export function usualAmount(
  learned: LearnedNames,
  words: string,
  foodKey: string,
): {readonly amount: number | null; readonly unit: string | null} {
  const known = learned.get(words);
  return known !== null && known.food_key === foodKey
    ? {amount: known.amount, unit: known.unit}
    : {amount: null, unit: null};
}

/** Three decimals, but never 0 for a very small amount. */
function roundAmount(value: number): number {
  const rounded = Math.round(value * 1000) / 1000;
  return rounded > 0 ? rounded : value;
}

/** Scales a known amount. An unknown amount stays unknown. */
export function scaleAmount(
  value: number | null,
  factor: number,
): number | null {
  return value === null ? null : roundAmount(value * factor);
}

/** Scales all nutrients. The kcal is then exactly the stated value. */
export function scaleNutrientsToKcal(
  nutrients: Nutrients,
  factor: number,
  kcal: number,
): Nutrients {
  return {...scaleNutrients(nutrients, factor), kcal};
}

/** The error for values that have no usable kcal. */
export function cannotScaleError(name: string, reason: string): CrumbError {
  return new CrumbError(
    'invalid_input',
    `Cannot scale "${name}" to a stated kcal, because ${reason}. ` +
      'Send nutrients with all the values that you know, and do not send scale_to_kcal.',
  );
}

/** The factor from the present kcal to the stated kcal. */
export function kcalFactor(
  source: {
    readonly name: string;
    readonly kcal: number | null;
    readonly flags: readonly string[];
  },
  kcal: number,
): number {
  if (source.kcal === null) {
    throw cannotScaleError(source.name, 'its kcal value is not known');
  }
  if (source.kcal === 0) {
    throw cannotScaleError(source.name, 'its kcal value is 0');
  }
  if (source.flags.includes(INCOMPLETE)) {
    throw cannotScaleError(
      source.name,
      'one of its ingredients has no kcal value',
    );
  }
  return kcal / source.kcal;
}

/** How many times a portion contains the basis of the food. */
function basisCount(food: FoodItem, portion: Portion): number | null {
  if (food.basis === 'per_100g') {
    return portion.grams === null ? null : portion.grams / 100;
  }
  if (portion.servings !== null) return portion.servings;
  return portion.grams === null || food.serving_grams === null
    ? null
    : portion.grams / food.serving_grams;
}

/**
 * Finds the amount of a food that has the stated kcal. Without a unit, the
 * amount is in grams or in servings, as the values of the food are.
 */
export function scaleFoodToKcal(options: {
  readonly portions: PortionService;
  readonly food: FoodItem;
  readonly kcal: number;
  readonly unit: string | undefined;
  readonly words: string | undefined;
  readonly action: 'log' | 'update';
}): ScaledFood {
  const {food, kcal, words} = options;
  const factor = kcalFactor(
    {name: food.name, kcal: food.nutrients.kcal, flags: food.flags},
    kcal,
  );
  const unit = options.unit ?? (food.basis === 'per_100g' ? 'g' : 'serving');
  const one = options.portions.resolve({
    food,
    amount: 1,
    unit,
    ...(words === undefined ? {} : {words}),
  });
  const count = one.known ? basisCount(food, one) : null;
  if (count === null) throw unknownUnitError(food, unit, options.action);
  const basisGrams =
    food.basis === 'per_100g' ? 100 : (food.serving_grams ?? null);
  return {
    amount: roundAmount(factor / count),
    unit,
    grams: scaleAmount(basisGrams, factor),
    nutrients: scaleNutrientsToKcal(food.nutrients, factor, kcal),
  };
}
