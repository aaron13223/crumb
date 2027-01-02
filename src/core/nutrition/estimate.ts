/** @fileoverview The estimate mark of a food. */
import type {FoodItem} from '../../schemas/foods.ts';

/** True if a log or a line of this food gets the estimate mark. */
export function isEstimateFood(food: FoodItem): boolean {
  return food.estimate || food.flags.includes('estimate');
}
