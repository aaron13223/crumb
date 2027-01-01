/**
 * @fileoverview The first and the last dates that a client can send. A
 * calculated day outside year 0000 to 9999 once made an endless loop. A
 * synchronous loop also stops the timeout, so the run does not end.
 */
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {startCrumb, TRANSPORTS} from './clients.ts';

const FIRST = '0000-01-01';
const LAST = '9999-12-31';

interface Period {
  readonly from: string;
  readonly to: string;
}

describe.each(TRANSPORTS)('date limits over %s', {timeout: 2000}, transport => {
  let crumb: Awaited<ReturnType<typeof startCrumb>>;

  beforeEach(async () => {
    crumb = await startCrumb(transport);
  });
  afterEach(() => crumb.close());

  async function ok(tool: string, args: Record<string, unknown>) {
    const answer = await crumb.write.call(tool, args);
    expect(answer.error).toBe('');
    return answer.data;
  }

  async function eat(foodDay: string) {
    await ok('log_food', {
      food_day: foodDay,
      meal: 'lunch',
      items: [{name: 'Test Dish', nutrients: {kcal: 100}}],
    });
  }

  it.each([
    [
      'week',
      FIRST,
      '0000-01-03',
      [
        [FIRST, '0000-01-02'],
        ['0000-01-03', '0000-01-03'],
      ],
    ],
    [
      'month',
      FIRST,
      '0000-02-01',
      [
        [FIRST, '0000-01-31'],
        ['0000-02-01', '0000-02-01'],
      ],
    ],
    [
      'week',
      '9999-12-26',
      LAST,
      [
        ['9999-12-26', '9999-12-26'],
        ['9999-12-27', LAST],
      ],
    ],
    [
      'month',
      '9999-11-30',
      LAST,
      [
        ['9999-11-30', '9999-11-30'],
        ['9999-12-01', LAST],
      ],
    ],
  ])('get_log %s from %s to %s', async (view, from, to, expected) => {
    await eat(from);
    await eat(to);
    const log = (await ok('get_log', {from, to, view})) as {
      averages: Period[];
    };
    expect(log.averages.map(part => [part.from, part.to])).toEqual(expected);
  });

  it.each(['day', 'entries'])('get_log %s at both ends', async view => {
    await ok('get_log', {from: FIRST, to: '0000-01-03', view});
    await ok('get_log', {from: '9999-12-30', to: LAST, view});
  });

  it.each([undefined, 'day', 'week', 'month', 'weekday', 'meal', 'food'])(
    'get_metrics at both ends with group_by %s',
    async groupBy => {
      await eat(FIRST);
      await eat(LAST);
      const more =
        groupBy === undefined ? {} : {group_by: groupBy, nutrients: ['kcal']};
      await ok('get_metrics', {to: LAST, ...more});
      await ok('get_metrics', {from: FIRST, to: '0000-01-03', ...more});
    },
  );

  it('keeps the first week on a real date', async () => {
    await eat(FIRST);
    const metrics = (await ok('get_metrics', {
      from: FIRST,
      to: '0000-01-03',
      group_by: 'week',
    })) as {groups: {key: string}[]};
    expect(metrics.groups.map(group => group.key)).toEqual([FIRST]);
  });

  it('compares at the last dates', async () => {
    await ok('get_metrics', {to: LAST, compare: 'previous'});
    await ok('get_metrics', {
      from: '0000-01-03',
      to: '0000-01-04',
      compare: 'previous',
    });
    await ok('get_metrics', {to: '0000-01-07'});
  });

  it.each([
    [{to: '0000-01-03'}, 'Send from'],
    [{to: '0000-01-06'}, 'Send from'],
    [{from: FIRST, to: '0000-01-03', compare: 'previous'}, 'leave out compare'],
    [
      {from: '0000-01-02', to: '0000-01-03', compare: 'previous'},
      'leave out compare',
    ],
  ])('refuses a period before year 0000: %o', async (args, text) => {
    const answer = await crumb.read.call('get_metrics', args);
    expect(answer.error).toContain('invalid_input');
    expect(answer.error).toContain(text);
  });

  it('refuses a copy whose time is after year 9999', async () => {
    await ok('log_food', {
      food_day: '2026-12-20',
      eaten_at: '2026-12-21T01:30:00+05:30',
      meal: 'dinner',
      items: [{name: 'Test Dish', nutrients: {kcal: 100}}],
    });
    const copy = await crumb.write.call('copy_entries', {
      from_day: '2026-12-20',
      to_day: LAST,
    });
    expect(copy.error).toContain('invalid_input');
    expect(copy.error).toContain('to_day');
  });

  it.each([FIRST, '1890-05-05', LAST])(
    'logs, edits and copies with a usual time on %s',
    async day => {
      await eat(day);
      await ok('log_water', {food_day: day, amount: 1, unit: 'glass'});
      const copy = (await ok('copy_entries', {
        from_day: day,
        to_day: day,
        include_water: true,
      })) as {entries: {id: string; eaten_at: string}[]};
      expect(copy.entries[0]?.eaten_at.slice(0, 10)).toBe(day);
      await ok('update_entry', {id: copy.entries[0]?.id, meal: 'dinner'});
    },
  );

  it('moves an entry with a usual time to the last date', async () => {
    await eat('2026-12-20');
    await ok('copy_entries', {from_day: '2026-12-20', to_day: LAST});
  });
});
