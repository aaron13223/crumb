/**
 * @fileoverview Finds lines whose stored grams do not fit their amount and
 * unit. Old versions of Crumb kept the grams of a line when its unit changed.
 */
import type {FoodItem} from '../../schemas/foods.ts';
import type {Ingredient} from '../../schemas/recipes.ts';
import type {FoodLookup, PortionService} from '../contracts/food_lookup.ts';
import {gramsOfWeightUnit} from '../portions/units.ts';

/**
 * A difference up to this part of the expected grams is rounding. The old
 * mistakes are much larger.
 */
const ROUNDING_LIMIT = 0.01;

/** A line and the grams that fit its amount and unit. */
export interface LineDifference<Line extends Ingredient> {
  readonly line: Line;
  readonly expectedGrams: number;
}

/** `null` if the amount and the unit do not give a sure weight. */
function gramsThatFit(
  line: Ingredient,
  food: FoodItem | null,
  portions: PortionService,
): number | null {
  const {amount, unit} = line;
  if (amount === null && unit === null) return null;
  const unitGrams = gramsOfWeightUnit(unit);
  // Without an amount, a unit of weight says nothing about the weight.
  if (amount === null && unitGrams !== null) return null;
  if (food === null) {
    return unitGrams === null || amount === null ? null : amount * unitGrams;
  }
  const portion = portions.resolve({
    food,
    amount: amount ?? undefined,
    unit: unit ?? undefined,
  });
  return portion.known ? portion.grams : null;
}

/**
 * Gives the lines whose stored grams differ from the grams of their amount and
 * unit. A difference is not always a mistake, because a user can set a weight.
 * Lines with unknown grams or an unknown weight of the unit are not examined.
 */
export function findLineDifferences<Line extends Ingredient>(
  lines: readonly Line[],
  foods: FoodLookup,
  portions: PortionService,
): LineDifference<Line>[] {
  const differences: LineDifference<Line>[] = [];
  for (const line of lines) {
    if (line.grams === null) continue;
    const food = line.food_key === null ? null : foods.get(line.food_key);
    const expectedGrams = gramsThatFit(line, food, portions);
    if (expectedGrams === null) continue;
    if (Math.abs(line.grams - expectedGrams) > expectedGrams * ROUNDING_LIMIT) {
      differences.push({line, expectedGrams});
    }
  }
  return differences;
}
