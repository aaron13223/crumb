/**
 * @fileoverview Nutrient arithmetic. `null` is "not known" and stays that way:
 * it is never counted as 0.
 */
import {NUTRIENT_KEYS} from '../../schemas/common.ts';
import type {Nutrients, NutrientsInput} from '../../schemas/common.ts';
import type {FoodItem, Portion} from '../../schemas/foods.ts';
import type {NutritionSum} from '../../schemas/recipes.ts';

/** Nutrients with nothing known. A new object each time. */
export function unknownNutrients(): Nutrients {
  return {
    kcal: null,
    protein_g: null,
    carbs_g: null,
    fat_g: null,
    fibre_g: null,
    sugar_g: null,
    sodium_mg: null,
    micros: {},
  };
}

/** Lays the given values over `base`. A field that is absent stays. */
export function withNutrients(
  base: Nutrients,
  input: NutrientsInput,
): Nutrients {
  const result: Nutrients = {
    ...base,
    micros: {...base.micros, ...input.micros},
  };
  for (const key of NUTRIENT_KEYS) {
    const value = input[key];
    if (value !== undefined) result[key] = value;
  }
  return result;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Multiplies each known value, rounded to 3 decimals. */
export function scaleNutrients(
  nutrients: Nutrients,
  factor: number,
): Nutrients {
  const result = unknownNutrients();
  for (const key of NUTRIENT_KEYS) {
    const value = nutrients[key];
    result[key] = value === null ? null : round(value * factor);
  }
  for (const [key, value] of Object.entries(nutrients.micros)) {
    result.micros[key] = round(value * factor);
  }
  return result;
}

/** Something with a name and nutrients, for a sum. */
export interface NamedNutrients {
  readonly name: string;
  readonly nutrients: Nutrients;
}

/**
 * Adds up the known values and names the lines with a missing value. Micros
 * are added too, but a missing micro is not reported, because most foods have
 * none.
 */
export function sumNutrients(lines: readonly NamedNutrients[]): NutritionSum {
  const total = unknownNutrients();
  const missing: NutritionSum['missing'] = [];
  for (const key of NUTRIENT_KEYS) {
    const names: string[] = [];
    for (const line of lines) {
      const value = line.nutrients[key];
      if (value === null) names.push(line.name);
      else total[key] = round((total[key] ?? 0) + value);
    }
    if (names.length > 0) missing.push({nutrient: key, names});
  }
  for (const line of lines) {
    for (const [key, value] of Object.entries(line.nutrients.micros)) {
      total.micros[key] = round((total.micros[key] ?? 0) + value);
    }
  }
  return {nutrients: total, missing};
}

/**
 * Nutrients of a portion of a food. All values are unknown when the portion
 * does not fit the basis of the food.
 */
export function nutrientsForPortion(
  food: FoodItem,
  portion: Portion,
): Nutrients {
  if (food.basis === 'per_100g') {
    return portion.grams === null
      ? unknownNutrients()
      : scaleNutrients(food.nutrients, portion.grams / 100);
  }
  if (portion.servings !== null) {
    return scaleNutrients(food.nutrients, portion.servings);
  }
  if (portion.grams !== null && food.serving_grams !== null) {
    return scaleNutrients(food.nutrients, portion.grams / food.serving_grams);
  }
  return unknownNutrients();
}
