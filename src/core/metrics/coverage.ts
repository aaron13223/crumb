/** @fileoverview Which values count. */
import type {LogEntry} from '../../schemas/log.ts';
import type {MetricName} from '../../schemas/metrics.ts';
import type {DayData, DayValue, NutrientDays} from './types.ts';
import {entryValue, isIncomplete, round3} from './values.ts';

/** The share that must have a value, in percent. */
const COVERAGE_PERCENT = 90;

/**
 * True if `part` is at least 90% of `whole`. It compares whole thousandths, so
 * that float errors do not change the result at the limit.
 */
function isEnough(part: number, whole: number): boolean {
  return (
    Math.round(part * 1000) * 100 >= Math.round(whole * 1000) * COVERAGE_PERCENT
  );
}

/** The rules of "Which values count" for one day. */
function dayCounts(
  nutrient: MetricName,
  entries: readonly LogEntry[],
  missing: number,
): boolean {
  if (missing === 0) return true;
  if (nutrient === 'kcal' || missing === entries.length) return false;
  let totalKcal = 0;
  let coveredKcal = 0;
  for (const entry of entries) {
    const kcal = entryValue(entry, 'kcal');
    if (kcal === null || isIncomplete(entry, 'kcal')) return false;
    totalKcal += kcal;
    if (!isIncomplete(entry, nutrient)) coveredKcal += kcal;
  }
  const enoughEntries = isEnough(entries.length - missing, entries.length);
  if (totalKcal === 0) return enoughEntries;
  if (nutrient === 'sodium_mg' && !enoughEntries) return false;
  return isEnough(coveredKcal, totalKcal);
}

function foodValue(day: DayData, nutrient: MetricName): DayValue {
  let known = 0;
  let missing = 0;
  let hasValue = day.entries.length === 0;
  for (const entry of day.entries) {
    const value = entryValue(entry, nutrient);
    if (isIncomplete(entry, nutrient)) missing += 1;
    if (value === null) continue;
    known += value;
    hasValue = true;
  }
  return {
    food_day: day.food_day,
    known: round3(known),
    entries: day.entries.length,
    missing,
    has_value: hasValue,
    counts: dayCounts(nutrient, day.entries, missing),
  };
}

/** See `NutrientDays`. */
export const nutrientDays: NutrientDays = (selection, nutrient) => {
  if (nutrient !== 'water_ml') {
    return selection.food_days.map(day => foodValue(day, nutrient));
  }
  return selection.water_days.flatMap(day =>
    day.water_ml === null
      ? []
      : [
          {
            food_day: day.food_day,
            known: round3(day.water_ml),
            entries: 0,
            missing: 0,
            has_value: true,
            counts: true,
          },
        ],
  );
};
