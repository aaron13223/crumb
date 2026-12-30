import {describe, expect, it} from 'vitest';
import {nutrients} from '../../../tests/fixtures/core.ts';
import type {LogEntry} from '../../schemas/log.ts';
import {groupDays} from './groups.ts';
import type {DayData} from './types.ts';

function entry(meal: LogEntry['meal'], name = 'Test Food'): LogEntry {
  return {meal, name, nutrients: nutrients({kcal: 100})} as LogEntry;
}

function day(foodDay: string, ...entries: LogEntry[]): DayData {
  return {food_day: foodDay, status: null, entries, water_ml: null};
}

const fast: DayData = {...day('2027-01-02'), status: 'fast'};

function dates(days: readonly DayData[]): string[] {
  return days.map(d => d.food_day);
}

describe('groupDays', () => {
  // 2026-12-28 and 2027-01-04 are Mondays.
  const food = [
    day('2026-12-27', entry('lunch')),
    day('2026-12-28', entry('dinner')),
    fast,
    day('2027-01-04', entry('breakfast')),
  ];
  const water = [day('2026-12-29'), day('2027-01-04')];
  const selection = {food_days: food, water_days: water};

  it('gives one group for each day with food or water, in date order', () => {
    const groups = groupDays('day', selection);
    expect(groups.map(g => g.key)).toEqual([
      '2026-12-27',
      '2026-12-28',
      '2026-12-29',
      '2027-01-02',
      '2027-01-04',
    ]);
    expect(groups[2]?.food_days).toEqual([]);
    expect(dates(groups[2]?.water_days ?? [])).toEqual(['2026-12-29']);
    expect(groups[3]?.food_days).toEqual([fast]);
    expect(groups[3]?.water_days).toEqual([]);
  });

  it('starts a week on Monday, also across the end of a year', () => {
    const groups = groupDays('week', selection);
    expect(groups.map(g => g.key)).toEqual([
      '2026-12-21',
      '2026-12-28',
      '2027-01-04',
    ]);
    expect(dates(groups[1]?.food_days ?? [])).toEqual([
      '2026-12-28',
      '2027-01-02',
    ]);
    expect(dates(groups[1]?.water_days ?? [])).toEqual(['2026-12-29']);
  });

  it('keeps the months of two years apart', () => {
    const groups = groupDays('month', selection);
    expect(groups.map(g => g.key)).toEqual(['2026-12', '2027-01']);
    expect(dates(groups[1]?.food_days ?? [])).toEqual([
      '2027-01-02',
      '2027-01-04',
    ]);
  });

  it('gives the weekdays from Monday to Sunday', () => {
    const groups = groupDays('weekday', selection);
    expect(groups.map(g => g.key)).toEqual([
      'monday',
      'tuesday',
      'saturday',
      'sunday',
    ]);
    expect(dates(groups[0]?.food_days ?? [])).toEqual([
      '2026-12-28',
      '2027-01-04',
    ]);
    expect(dates(groups[0]?.water_days ?? [])).toEqual(['2027-01-04']);
  });

  it('gives each meal only its days and entries, in the order of meals', () => {
    const lunch = entry('lunch', 'Rice');
    const dinner = entry('dinner', 'Dal');
    const later = entry('lunch', 'Roti');
    const groups = groupDays('meal', {
      food_days: [
        day('2027-01-01', dinner, lunch),
        fast,
        day('2027-01-03', later),
      ],
      water_days: water,
    });
    expect(groups).toEqual([
      {
        key: 'lunch',
        food_days: [day('2027-01-01', lunch), day('2027-01-03', later)],
        water_days: [],
      },
      {key: 'dinner', food_days: [day('2027-01-01', dinner)], water_days: []},
    ]);
  });

  it('gives no group without a day', () => {
    const empty = {food_days: [], water_days: []};
    expect(groupDays('day', empty)).toEqual([]);
    expect(groupDays('meal', {food_days: [fast], water_days: []})).toEqual([]);
  });
});
