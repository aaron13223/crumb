import {describe, expect, it} from 'vitest';
import {FixedClock} from '../../../tests/fixtures/core.ts';
import type {Meal} from '../../schemas/common.ts';
import type {MealStart} from '../../schemas/settings.ts';
import {DEFAULT_USER_SETTINGS} from '../contracts/settings.ts';
import {ClockDayRules} from './day_rules.ts';

function rulesFor(
  options: {
    now?: string;
    timezone?: string;
    mealTimes?: readonly MealStart[];
    dayStart?: string;
  } = {},
): ClockDayRules {
  return new ClockDayRules(
    new FixedClock(options.now ?? '2026-12-27T23:59:00+05:30'),
    options.timezone ?? 'Asia/Kolkata',
    {
      read: () => ({
        meal_times: [
          ...(options.mealTimes ?? DEFAULT_USER_SETTINGS.meal_times),
        ],
        day_start: options.dayStart ?? '00:00',
      }),
    },
  );
}

function clockOf(
  rules: ClockDayRules,
  meal: Meal | null,
  day = '2026-12-20',
): string {
  return rules.usualTime(day, meal).slice(11, 16);
}

function clocksFor(mealTimes: readonly MealStart[]): string[] {
  const rules = rulesFor({mealTimes});
  return (['breakfast', 'lunch', 'snack', 'dinner'] as const).map(meal =>
    clockOf(rules, meal),
  );
}

describe('usual time of a meal', () => {
  it('is the middle of each meal with the default settings', () => {
    expect(clocksFor(DEFAULT_USER_SETTINGS.meal_times)).toEqual([
      '08:00',
      '13:30',
      '17:30',
      '21:30',
    ]);
    expect(rulesFor().usualTime('2026-12-20', null)).toBe(
      '2026-12-20T12:00:00+05:30',
    );
  });

  it('follows a changed meal_times and stops at the end of the food day', () => {
    expect(
      clocksFor([
        {time: '07:00', meal: 'breakfast'},
        {time: '12:00', meal: 'lunch'},
        {time: '15:00', meal: 'snack'},
        {time: '22:00', meal: 'dinner'},
      ]),
    ).toEqual(['09:30', '13:30', '18:30', '23:00']);
  });

  it('puts dinner after lunch without a meal that starts at midnight', () => {
    expect(
      clocksFor([
        {time: '07:00', meal: 'breakfast'},
        {time: '12:00', meal: 'lunch'},
        {time: '19:00', meal: 'dinner'},
      ]),
    ).toEqual(['09:30', '15:30', '17:30', '21:30']);
  });

  it('takes the first snack between lunch and dinner', () => {
    expect(
      clocksFor([
        {time: '06:00', meal: 'snack'},
        {time: '08:00', meal: 'breakfast'},
        {time: '12:00', meal: 'lunch'},
        {time: '15:00', meal: 'snack'},
        {time: '17:00', meal: 'snack'},
        {time: '19:00', meal: 'dinner'},
      ])[2],
    ).toBe('16:00');
  });

  it('takes the first snack of the food day without one before dinner', () => {
    const mealTimes: MealStart[] = [
      {time: '02:00', meal: 'snack'},
      {time: '06:00', meal: 'breakfast'},
      {time: '10:00', meal: 'snack'},
      {time: '12:00', meal: 'lunch'},
      {time: '19:00', meal: 'dinner'},
    ];
    expect(clockOf(rulesFor({mealTimes}), 'snack')).toBe('04:00');
    expect(clockOf(rulesFor({mealTimes, dayStart: '05:00'}), 'snack')).toBe(
      '11:00',
    );
  });

  it('uses the default time for a meal that is not in the list', () => {
    expect(clocksFor([{time: '05:00', meal: 'breakfast'}])).toEqual([
      '14:30',
      '13:30',
      '17:30',
      '21:30',
    ]);
  });

  it('puts a time before the day start on the next calendar date', () => {
    const rules = rulesFor({
      dayStart: '04:00',
      mealTimes: [
        {time: '08:00', meal: 'breakfast'},
        {time: '22:00', meal: 'dinner'},
      ],
    });
    // Dinner continues from 22:00 to the day start, so its middle is 01:00.
    expect(rules.usualTime('2026-12-20', 'dinner')).toBe(
      '2026-12-21T01:00:00+05:30',
    );
    expect(rules.usualTime('2026-12-20', 'breakfast')).toBe(
      '2026-12-20T15:00:00+05:30',
    );
  });

  it('is never later than now for today', () => {
    const rules = rulesFor({now: '2026-12-27T09:00:00+05:30'});
    expect(rules.usualTime('2026-12-27', 'breakfast')).toBe(
      '2026-12-27T08:00:00+05:30',
    );
    expect(rules.usualTime('2026-12-27', 'dinner')).toBe(
      '2026-12-27T09:00:00+05:30',
    );
    // A day after today keeps the usual time.
    expect(rules.usualTime('2026-12-28', 'dinner')).toBe(
      '2026-12-28T21:30:00+05:30',
    );
  });

  it('takes the food day and the calendar date as today', () => {
    const rules = rulesFor({
      now: '2026-12-28T02:00:00+05:30',
      dayStart: '04:00',
    });
    const now = '2026-12-28T02:00:00+05:30';
    expect(rules.usualTime('2026-12-27', null)).toBe(
      '2026-12-27T12:00:00+05:30',
    );
    expect(rules.usualTime('2026-12-28', null)).toBe(now);
  });

  it('follows the clock changes of the time zone', () => {
    const timezone = 'Europe/Berlin';
    const rules = rulesFor({timezone, now: '2027-01-01T00:00:00Z'});
    expect(rules.usualTime('2026-03-28', null)).toBe(
      '2026-03-28T12:00:00+01:00',
    );
    expect(rules.usualTime('2026-03-29', null)).toBe(
      '2026-03-29T12:00:00+02:00',
    );
    // 02:30 does not occur on 29 March. It moves forward by the gap.
    const night = rulesFor({
      timezone,
      now: '2027-01-01T00:00:00Z',
      mealTimes: [
        {time: '01:00', meal: 'dinner'},
        {time: '04:00', meal: 'breakfast'},
      ],
    });
    expect(night.usualTime('2026-03-29', 'dinner')).toBe(
      '2026-03-29T03:30:00+02:00',
    );
    // With a day start of 03:00, the gap must not give the next food day.
    const late = rulesFor({
      timezone,
      now: '2027-01-01T00:00:00Z',
      mealTimes: [{time: '02:00', meal: 'dinner'}],
      dayStart: '03:00',
    });
    expect(late.usualTime('2026-03-28', 'dinner')).toBe(
      '2026-03-29T01:30:00+01:00',
    );
  });

  it('uses 12:00 UTC for a date without a local time', () => {
    const rules = rulesFor({dayStart: '13:00'});
    for (const day of ['9999-12-31', '0050-01-01']) {
      expect(rules.usualTime(day, null)).toBe(`${day}T12:00:00+00:00`);
    }
    expect(() =>
      rules.moveTime('2026-12-27T14:00:00+05:30', '2026-12-26', '9999-12-31'),
    ).toThrow(/different to_day/);
  });
});
