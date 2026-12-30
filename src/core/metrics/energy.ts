/** @fileoverview Figures in relation to energy. Owner: L3. */
import type {MetricName} from '../../schemas/metrics.ts';
import type {DayValue, EnergyPercent, PerThousandKcal} from './types.ts';
import {round3} from './values.ts';

const KCAL_PER_GRAM: ReadonlyMap<MetricName, number> = new Map([
  ['protein_g', 4],
  ['carbs_g', 4],
  ['fat_g', 9],
  ['saturated_fat_g', 9],
]);

/**
 * The sum of the values divided by the sum of the kcal, over the days that
 * count in both lists. `null` with no such day, or with 0 kcal.
 */
function perKcal(
  values: readonly DayValue[],
  kcal: readonly DayValue[],
): number | null {
  const kcalOfDay = new Map(
    kcal.filter(v => v.counts).map(v => [v.food_day, v.known]),
  );
  let amount = 0;
  let energy = 0;
  for (const value of values) {
    const dayKcal = kcalOfDay.get(value.food_day);
    if (!value.counts || dayKcal === undefined) continue;
    amount += value.known;
    energy += dayKcal;
  }
  return energy === 0 ? null : amount / energy;
}

/** See `EnergyPercent`. */
export const energyPercent: EnergyPercent = (nutrient, values, kcal) => {
  const factor = KCAL_PER_GRAM.get(nutrient);
  if (factor === undefined) return null;
  const ratio = perKcal(values, kcal);
  return ratio === null ? null : round3(ratio * factor * 100);
};

/** See `PerThousandKcal`. */
export const perThousandKcal: PerThousandKcal = (fibre, kcal) => {
  const ratio = perKcal(fibre, kcal);
  return ratio === null ? null : round3(ratio * 1000);
};
