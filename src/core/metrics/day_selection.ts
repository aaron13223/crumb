/** @fileoverview Which days count. Owner: L2. */
import type {LeftOutReason} from '../../schemas/metrics.ts';
import {eachDay} from '../day/calendar.ts';
import type {DayData, LeftOutDay, SelectDays} from './types.ts';

/** Why the day cannot count, before the check for food or water. */
function barred(
  foodDay: string,
  today: string,
  data: DayData | undefined,
): LeftOutReason | null {
  if (foodDay > today) return 'future';
  if (foodDay === today) return 'today';
  return data?.status === 'incomplete' ? 'incomplete' : null;
}

function hasOneMeal(day: DayData): boolean {
  return new Set(day.entries.map(entry => entry.meal)).size === 1;
}

/** See `SelectDays`. */
export const selectDays: SelectDays = (period, today, days) => {
  const byDay = new Map(days.map(day => [day.food_day, day]));
  const foodDays: DayData[] = [];
  const waterDays: DayData[] = [];
  const leftOut: LeftOutDay[] = [];
  for (const foodDay of eachDay(period.from, period.to)) {
    const data = byDay.get(foodDay);
    const reason = barred(foodDay, today, data);
    if (reason !== null) {
      leftOut.push({food_day: foodDay, reason});
      continue;
    }
    if (data !== undefined && data.water_ml !== null) waterDays.push(data);
    if (
      data !== undefined &&
      (data.entries.length > 0 || data.status === 'fast')
    ) {
      foodDays.push(data);
    } else {
      leftOut.push({food_day: foodDay, reason: 'no_food'});
    }
  }
  return {
    food_days: foodDays,
    water_days: waterDays,
    left_out: leftOut,
    check_days: foodDays
      .filter(day => day.status === null && hasOneMeal(day))
      .map(day => day.food_day),
  };
};
