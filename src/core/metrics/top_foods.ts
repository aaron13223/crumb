/** @fileoverview The foods that give a nutrient. */
import type {LogEntry} from '../../schemas/log.ts';
import {normalizeText} from '../text/normalize.ts';
import type {TopFoods} from './types.ts';
import {entryValue, isIncomplete, round3} from './values.ts';

interface Food {
  readonly food_key: string | null;
  /** The entry that gives the name: the newest one. */
  newest: LogEntry;
  /** The sum of the known values. `null` if there is none. */
  sum: number | null;
  entries: number;
  missing: number;
}

function compare(a: string | number, b: string | number): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * The order of two entries in time: food day, time of the meal, creation time
 * and ID. An entry without a known time is older than one with a known time.
 * A usual time is not known.
 */
function compareAge(a: LogEntry, b: LogEntry): number {
  const time = (entry: LogEntry) =>
    entry.eaten_at === null || entry.time_assumed
      ? -Infinity
      : Date.parse(entry.eaten_at);
  return (
    compare(a.food_day, b.food_day) ||
    compare(time(a), time(b)) ||
    compare(a.created_at, b.created_at) ||
    compare(a.id, b.id)
  );
}

/** A name of only symbols has no normal form, so it stays as it is. */
function nameForm(name: string): string {
  return normalizeText(name) || name;
}

/**
 * The largest amount first and unknown amounts last. For equal amounts, the
 * name and then the key give the order.
 */
function compareFoods(a: Food, b: Food): number {
  // An amount is never negative, so -1 puts an unknown amount after 0.
  const amount = (food: Food) => (food.sum === null ? -1 : round3(food.sum));
  return (
    compare(amount(b), amount(a)) ||
    compare(nameForm(a.newest.name), nameForm(b.newest.name)) ||
    compare(a.food_key ?? '', b.food_key ?? '')
  );
}

/**
 * See `TopFoods`. A food has the name of its newest entry. `known_total` is
 * `null` if no entry has a value. A period with only fast days has 0.
 */
export const topFoods: TopFoods = (nutrient, foodDays, limit) => {
  const foods = new Map<string, Food>();
  let total: number | null = null;
  let withoutValue = 0;
  let entries = 0;
  for (const entry of foodDays.flatMap(day => day.entries)) {
    // A keyed food and an unkeyed food with the same name stay separate.
    const id =
      entry.food_key === null
        ? `name:${nameForm(entry.name)}`
        : `key:${entry.food_key}`;
    const food = foods.get(id) ?? {
      food_key: entry.food_key,
      newest: entry,
      sum: null,
      entries: 0,
      missing: 0,
    };
    foods.set(id, food);
    if (compareAge(entry, food.newest) > 0) food.newest = entry;
    entries += 1;
    food.entries += 1;
    const value = entryValue(entry, nutrient);
    if (isIncomplete(entry, nutrient)) {
      food.missing += 1;
      withoutValue += 1;
    }
    if (value !== null) {
      food.sum = (food.sum ?? 0) + value;
      total = (total ?? 0) + value;
    }
  }
  if (entries === 0 && foodDays.some(day => day.status === 'fast')) total = 0;
  return {
    nutrient,
    known_total: total === null ? null : round3(total),
    entries_without_value: withoutValue,
    food_count: foods.size,
    foods: [...foods.values()]
      .sort(compareFoods)
      .slice(0, limit)
      .map(food => ({
        food_key: food.food_key,
        name: food.newest.name,
        amount: food.sum === null ? null : round3(food.sum),
        share:
          food.sum === null || total === null || total === 0
            ? null
            : round3((food.sum / total) * 100),
        entries: food.entries,
        entries_without_value: food.missing,
      })),
  };
};
