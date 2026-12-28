/** @fileoverview Private catalog rank metadata for rival checks. */
import type {FoodItem} from '../../schemas/foods.ts';

const ranks = new WeakMap<FoodItem, number | null>();

/** Remembers the catalog rank of a food without changing the public schema. */
export function rememberRank(food: FoodItem, rank: number | null): void {
  ranks.set(food, rank);
}

/** The remembered catalog rank, or undefined for a food from another source. */
export function rankOf(food: FoodItem): number | null | undefined {
  return ranks.get(food);
}
