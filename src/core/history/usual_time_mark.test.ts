import type Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import type {LogEntry} from '../../schemas/log.ts';
import {searchFoodInputSchema} from '../../schemas/foods.ts';
import {setupFlow} from '../flow/test_helpers.ts';
import {SqliteLogService} from '../log/log_service.ts';
import {topFoods} from '../metrics/top_foods.ts';
import {SqliteEatenBefore} from '../search/eaten_before.ts';
import {SqliteUsage} from './usage.ts';

const STAMP = '2026-12-20T08:00:00.000Z';

function insert(
  db: Database.Database,
  id: string,
  name: string,
  eatenAt: string | null,
  timeAssumed: boolean,
): void {
  db.prepare(
    `INSERT INTO log_entries
       (id, food_day, eaten_at, time_assumed, meal, name, amount, unit, kcal,
        food_key, source, created_at, updated_at)
     VALUES (?, '2026-12-20', ?, ?, 'dinner', ?, 1, 'katori', 100,
       'own:testfood01', 'stated', ?, ?)`,
  ).run(id, eatenAt, timeAssumed ? 1 : 0, name, STAMP, STAMP);
}

/** What the food lists show for one entry with a time and one more. */
function shown(eatenAt: string | null, timeAssumed: boolean) {
  const {app, main, clock} = setupFlow();
  // An exact time at noon, and an entry with the given time of dinner.
  insert(main, 'entry:a', 'Noon Stew', '2026-12-20T12:00:00+05:30', false);
  insert(main, 'entry:b', 'Night Stew', eatenAt, timeAssumed);
  const usage = new SqliteUsage(main)
    .detailsForFoods(['own:testfood01'])
    .get('own:testfood01');
  const past = app.searchFood(
    searchFoodInputSchema.parse({query: 'stew'}),
  ).past_foods;
  const entries: LogEntry[] = new SqliteLogService(main, clock).day(
    '2026-12-20',
  );
  const top = topFoods(
    'kcal',
    [{food_day: '2026-12-20', status: null, entries} as never],
    5,
  );
  return {
    usage: usage?.last_logged,
    eaten: new SqliteEatenBefore(main).get(['own:testfood01']),
    many: new SqliteEatenBefore(main).getMany([['own:testfood01']]),
    past: past?.map(food => [food.name, food.entry_id, food.last_logged]),
    top: top.foods.map(food => food.name),
  };
}

describe('the mark of a usual time', () => {
  it('does not change which foods are the latest or the usual ones', () => {
    const withoutTime = shown(null, false);
    expect(shown('2026-12-20T21:30:00+05:30', true)).toEqual(withoutTime);
    // An exact time at the same clock time does change the answer.
    expect(shown('2026-12-20T21:30:00+05:30', false)).not.toEqual(withoutTime);
  });
});
