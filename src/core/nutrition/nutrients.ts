/**
 * @fileoverview Nutrient arithmetic. `null` is "not known" and stays that way:
 * it is never counted as 0.
 */
import {NUTRIENT_KEYS} from '../../schemas/common.ts';
import type {
  NutrientKey,
  Nutrients,
  NutrientsInput,
} from '../../schemas/common.ts';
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

function isNutrientKey(name: string): name is NutrientKey {
  return (NUTRIENT_KEYS as readonly string[]).includes(name);
}

/**
 * The value of one nutrient, from its own field or from `micros`. `null` means
 * not known.
 */
export function nutrientValue(
  nutrients: Nutrients,
  name: string,
): number | null {
  return isNutrientKey(name)
    ? nutrients[name]
    : (nutrients.micros[name] ?? null);
}

/** True if at least one value is known. */
export function hasKnownValue(nutrients: Nutrients): boolean {
  return (
    NUTRIENT_KEYS.some(key => nutrients[key] !== null) ||
    Object.keys(nutrients.micros).length > 0
  );
}

/** True if the value is not known, or if it is only a minimum. */
export function isIncompleteValue(nutrients: Nutrients, name: string): boolean {
  return (
    nutrientValue(nutrients, name) === null ||
    (nutrients.partial?.includes(name) ?? false)
  );
}

/**
 * Marks the values that are only a minimum. A value that is not known gets no
 * mark. Without such a value, the nutrients have no `partial` field.
 */
export function withPartial(
  nutrients: Nutrients,
  partial: readonly string[],
): Nutrients {
  const {partial: _old, ...rest} = nutrients;
  const keys = [
    ...NUTRIENT_KEYS,
    ...Object.keys(nutrients.micros).sort(),
  ].filter(
    key => partial.includes(key) && nutrientValue(nutrients, key) !== null,
  );
  return keys.length === 0 ? rest : {...rest, partial: keys};
}

/** Reads a stored list of nutrient names. Other contents are ignored. */
export function partialFrom(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((name): name is string => typeof name === 'string')
    : [];
}

/** Reads the nutrients that a food or an ingredient has in `nutrients_json`. */
export function nutrientsFromJson(json: string): Nutrients {
  const {partial, ...values} = JSON.parse(json) as Partial<Nutrients>;
  return withPartial(
    withNutrients(unknownNutrients(), values),
    partialFrom(partial),
  );
}

/**
 * Lays the given values over `base`. A field that is absent stays. A given
 * value is complete, so it is not partial.
 */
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
  return withPartial(
    result,
    (base.partial ?? []).filter(name =>
      isNutrientKey(name)
        ? input[name] === undefined
        : input.micros?.[name] === undefined,
    ),
  );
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
  return withPartial(result, nutrients.partial ?? []);
}

/** The flag for a food or an entry whose kcal value is not complete. */
export const INCOMPLETE_NUTRITION = 'incomplete_nutrition';

/** Something with a name and nutrients, for a sum. */
export interface NamedNutrients {
  readonly name: string;
  readonly nutrients: Nutrients;
}

/**
 * Adds up the known values and names the lines with a missing or partial
 * value. The sum of such a nutrient is partial. This applies also to micros,
 * but `missing` does not name them, because most foods have none.
 */
export function sumNutrients(lines: readonly NamedNutrients[]): NutritionSum {
  const total = unknownNutrients();
  const missing: NutritionSum['missing'] = [];
  for (const key of NUTRIENT_KEYS) {
    const names: string[] = [];
    for (const line of lines) {
      const value = line.nutrients[key];
      if (isIncompleteValue(line.nutrients, key)) names.push(line.name);
      if (value !== null) total[key] = round((total[key] ?? 0) + value);
    }
    if (names.length > 0) missing.push({nutrient: key, names});
  }
  for (const line of lines) {
    for (const [key, value] of Object.entries(line.nutrients.micros)) {
      total.micros[key] = round((total.micros[key] ?? 0) + value);
    }
  }
  const partial = [...NUTRIENT_KEYS, ...Object.keys(total.micros)].filter(
    name => lines.some(line => isIncompleteValue(line.nutrients, name)),
  );
  return {nutrients: withPartial(total, partial), missing};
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
