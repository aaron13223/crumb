/** @fileoverview Groups of days for `group_by`. Owner: L6. */
import {MEALS} from '../../schemas/common.ts';
import {startOfWeek, weekdayIndex} from '../day/calendar.ts';
import type {DayData, DayGroup, DayGroupBy, GroupDays} from './types.ts';

const WEEKDAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;

/** The key of a day, for each group of whole days. */
const KEY_OF: Record<Exclude<DayGroupBy, 'meal'>, (day: string) => string> = {
  day: day => day,
  week: startOfWeek,
  month: day => day.slice(0, 7),
  weekday: day => WEEKDAYS[weekdayIndex(day)] ?? 'sunday',
};

interface Group extends DayGroup {
  readonly food_days: DayData[];
  readonly water_days: DayData[];
}

function mealGroups(foodDays: readonly DayData[]): DayGroup[] {
  return MEALS.map(meal => ({
    key: meal,
    food_days: foodDays
      .map(day => ({
        ...day,
        entries: day.entries.filter(entry => entry.meal === meal),
      }))
      .filter(day => day.entries.length > 0),
    water_days: [],
  })).filter(group => group.food_days.length > 0);
}

/** See `GroupDays`. */
export const groupDays: GroupDays = (groupBy, selection) => {
  if (groupBy === 'meal') return mealGroups(selection.food_days);
  const keyOf = KEY_OF[groupBy];
  const groups = new Map<string, Group>();
  const groupOf = (day: DayData): Group => {
    const key = keyOf(day.food_day);
    const group = groups.get(key) ?? {key, food_days: [], water_days: []};
    groups.set(key, group);
    return group;
  };
  for (const day of selection.food_days) groupOf(day).food_days.push(day);
  for (const day of selection.water_days) groupOf(day).water_days.push(day);
  // Date keys sort as text. Weekdays have the order of the week.
  const place = (key: string) =>
    groupBy === 'weekday'
      ? String((WEEKDAYS as readonly string[]).indexOf(key))
      : key;
  return [...groups.values()].sort((a, b) =>
    place(a.key) < place(b.key) ? -1 : 1,
  );
};
