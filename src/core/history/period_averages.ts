/** @fileoverview The averages of `get_log`: for each day, week or month. */
import {NUTRIENT_KEYS} from '../../schemas/common.ts';
import type {LogDay, PeriodAverage} from '../../schemas/log.ts';
import type {MetricName} from '../../schemas/metrics.ts';
import {eachDay, startOfWeek} from '../day/calendar.ts';
import {compareText} from '../log/log_rows.ts';
import {nutrientDays} from '../metrics/coverage.ts';
import {selectDays} from '../metrics/day_selection.ts';
import {describeValues} from '../metrics/statistics.ts';
import type {DayData, DaySelection, Period} from '../metrics/types.ts';
import {round3} from '../metrics/values.ts';
import {unknownNutrients, withPartial} from '../nutrition/nutrients.ts';

/**
 * The figures of one day for the view `day`. They are the totals of the day,
 * also for today and for an incomplete day.
 */
export function dayAverage(day: LogDay): PeriodAverage {
  const average = unknownNutrients();
  const daysUsed: PeriodAverage['days_used'] = {};
  for (const nutrient of NUTRIENT_KEYS) {
    const total = day.total.nutrients[nutrient];
    average[nutrient] = total === null ? null : round3(total);
    daysUsed[nutrient] = total === null ? 0 : 1;
  }
  for (const [key, total] of Object.entries(day.total.nutrients.micros).sort(
    (a, b) => compareText(a[0], b[0]),
  )) {
    average.micros[key] = round3(total);
    daysUsed[key] = 1;
  }
  return {
    from: day.food_day,
    to: day.food_day,
    days_with_food: day.entry_count > 0 ? 1 : 0,
    average: withPartial(average, day.total.nutrients.partial ?? []),
    days_used: daysUsed,
    incomplete: day.total.missing.map(part => ({
      nutrient: part.nutrient,
      days: [day.food_day],
    })),
    water_ml: day.water_ml,
    days_with_water: day.water_ml === null ? 0 : 1,
  };
}

/** The micronutrient keys of the entries of the days that count. */
function microKeys(selection: DaySelection): string[] {
  const keys = selection.food_days.flatMap(day =>
    day.entries.flatMap(entry => Object.keys(entry.nutrients.micros)),
  );
  return [...new Set(keys)].sort(compareText);
}

/**
 * The averages of one week or month, with the rules of `get_metrics`.
 * `incomplete` has no micronutrients, so that the answer stays small.
 */
function periodAverage(
  period: Period,
  today: string,
  days: readonly DayData[],
): PeriodAverage {
  const selection = selectDays(period, today, days);
  const statisticsOf = (nutrient: MetricName) =>
    describeValues(nutrientDays(selection, nutrient));

  const average = unknownNutrients();
  const daysUsed: PeriodAverage['days_used'] = {};
  const incomplete: PeriodAverage['incomplete'] = [];
  for (const nutrient of NUTRIENT_KEYS) {
    const values = nutrientDays(selection, nutrient);
    const statistics = describeValues(values);
    average[nutrient] = statistics.mean;
    daysUsed[nutrient] = statistics.days_used;
    const missingDays = values
      .filter(value => value.missing > 0)
      .map(value => value.food_day);
    if (missingDays.length > 0) {
      incomplete.push({nutrient, days: missingDays});
    }
  }
  for (const key of microKeys(selection)) {
    const statistics = statisticsOf(key);
    if (statistics.mean !== null) average.micros[key] = statistics.mean;
    daysUsed[key] = statistics.days_used;
  }
  const water = statisticsOf('water_ml');
  return {
    from: period.from,
    to: period.to,
    days_with_food: selection.food_days.filter(day => day.entries.length > 0)
      .length,
    average,
    days_used: daysUsed,
    incomplete,
    water_ml: water.mean,
    days_with_water: water.days_used,
  };
}

/** The weeks or months of the range, cut to the range. */
function periodsFor(range: Period, view: 'week' | 'month'): Period[] {
  const periods = new Map<string, Period>();
  for (const day of eachDay(range.from, range.to)) {
    const key = view === 'week' ? startOfWeek(day) : day.slice(0, 7);
    periods.set(key, {from: periods.get(key)?.from ?? day, to: day});
  }
  return [...periods.values()];
}

/**
 * The averages of each week or month of `range` that has food, water or a
 * status. `days` has one item for each such day.
 */
export function periodAverages(
  range: Period,
  view: 'week' | 'month',
  today: string,
  days: readonly DayData[],
): PeriodAverage[] {
  return periodsFor(range, view)
    .filter(period =>
      days.some(
        day => day.food_day >= period.from && day.food_day <= period.to,
      ),
    )
    .map(period => periodAverage(period, today, days));
}
