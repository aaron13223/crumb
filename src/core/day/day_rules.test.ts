import {describe, expect, it} from 'vitest';
import type {Meal} from '../../schemas/common.ts';
import type {MealStart, UserSettings} from '../../schemas/settings.ts';
import {FixedClock} from '../../../tests/fixtures/core.ts';
import {DEFAULT_USER_SETTINGS} from '../contracts/settings.ts';
import type {SettingsService} from '../contracts/settings.ts';
import {ClockDayRules} from './day_rules.ts';

interface MutableSettings extends Pick<SettingsService, 'read'> {
  set(settings: UserSettings): void;
}

function mutableSettings(initial: UserSettings): MutableSettings {
  let current = initial;
  return {
    read: () => current,
    set: settings => {
      current = settings;
    },
  };
}

function settingsWith(changes: Partial<UserSettings>): UserSettings {
  return {
    meal_times: (changes.meal_times ?? DEFAULT_USER_SETTINGS.meal_times).map(
      meal => ({...meal}),
    ),
    day_start: changes.day_start ?? DEFAULT_USER_SETTINGS.day_start,
  };
}

function rulesWith(
  now: string,
  timezone: string,
  settings: UserSettings,
): ClockDayRules {
  return new ClockDayRules(new FixedClock(now), timezone, {
    read: () => settings,
  });
}

function rulesFor(
  now: string,
  dayStart: string = DEFAULT_USER_SETTINGS.day_start,
): ClockDayRules {
  return rulesWith(now, 'Asia/Kolkata', settingsWith({day_start: dayStart}));
}

function mealAt(localTime: string, mealTimes: MealStart[]): Meal {
  const rules = rulesWith(
    `2026-12-27T${localTime}:00+05:30`,
    'Asia/Kolkata',
    settingsWith({meal_times: mealTimes}),
  );
  return rules.resolve({}).meal;
}

function oldMealForHour(hour: number): Meal {
  if (hour >= 5 && hour <= 10) return 'breakfast';
  if (hour >= 11 && hour <= 15) return 'lunch';
  if (hour >= 16 && hour <= 18) return 'snack';
  if (hour >= 19 && hour <= 23) return 'dinner';
  return 'snack';
}

const clock = new FixedClock();
const defaultRules = new ClockDayRules(clock, 'Asia/Kolkata');

describe('ClockDayRules day and meal fallback', () => {
  it('assumes now, today and the meal', () => {
    expect(defaultRules.resolve({})).toEqual({
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T13:05:00+05:30',
      meal: 'lunch',
      assumed: ['food_day', 'eaten_at', 'meal'],
    });
  });

  it('uses DEFAULT_USER_SETTINGS without a settings service', () => {
    const rules = new ClockDayRules(
      new FixedClock('2026-12-27T01:30:00+05:30'),
      'Asia/Kolkata',
    );
    expect(rules.today()).toBe('2026-12-27');
    expect(rules.resolve({})).toEqual({
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T01:30:00+05:30',
      meal: 'snack',
      assumed: ['food_day', 'eaten_at', 'meal'],
    });
  });

  it('keeps a sent food day for an entry at 01:30', () => {
    const when = defaultRules.resolve({
      food_day: '2026-12-26',
      eaten_at: '2026-12-27T01:30:00+05:30',
      meal: 'dinner',
    });
    expect(when.food_day).toBe('2026-12-26');
    expect(when.assumed).toEqual([]);
  });

  it('uses the local date and hour of a time with another offset', () => {
    const when = defaultRules.resolve({eaten_at: '2026-12-26T20:00:00Z'});
    expect(when.food_day).toBe('2026-12-27');
    expect(when.eaten_at).toBe('2026-12-26T20:00:00Z');
    expect(when.meal).toBe('snack');
  });

  it('gives the usual time for another day and asks for a meal without one', () => {
    expect(
      defaultRules.resolve({food_day: '2026-12-20', meal: 'lunch'}),
    ).toEqual({
      food_day: '2026-12-20',
      eaten_at: '2026-12-20T13:30:00+05:30',
      time_assumed: true,
      meal: 'lunch',
      assumed: ['eaten_at'],
    });
    expect(() => defaultRules.resolve({food_day: '2026-12-20'})).toThrow(
      /Send meal/,
    );
  });

  it('keeps the calendar date at 01:30 with day_start 00:00', () => {
    const rules = rulesFor('2026-12-27T01:30:00+05:30', '00:00');
    expect(rules.today()).toBe('2026-12-27');
    expect(rules.resolve({})).toEqual({
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T01:30:00+05:30',
      meal: 'snack',
      assumed: ['food_day', 'eaten_at', 'meal'],
    });
  });

  it('uses the day before at 01:30 with day_start 04:00', () => {
    const rules = rulesFor('2026-12-27T01:30:00+05:30', '04:00');
    expect(rules.today()).toBe('2026-12-26');
    expect(rules.resolveDay({})).toEqual({
      food_day: '2026-12-26',
      eaten_at: '2026-12-27T01:30:00+05:30',
      assumed: ['food_day', 'eaten_at'],
    });
  });

  it('starts the day at exactly 04:00 and not at 03:59', () => {
    const atStart = rulesFor('2026-12-27T04:00:00+05:30', '04:00');
    expect(atStart.today()).toBe('2026-12-27');
    expect(atStart.resolve({}).food_day).toBe('2026-12-27');
    const before = rulesFor('2026-12-27T03:59:00+05:30', '04:00');
    expect(before.today()).toBe('2026-12-26');
    expect(before.resolve({}).food_day).toBe('2026-12-26');
  });

  it('assumes the food day from eaten_at with day_start 04:00', () => {
    const rules = rulesFor('2026-12-27T13:05:00+05:30', '04:00');
    expect(rules.resolveDay({eaten_at: '2026-12-27T01:30:00+05:30'})).toEqual({
      food_day: '2026-12-26',
      eaten_at: '2026-12-27T01:30:00+05:30',
      assumed: ['food_day'],
    });
    expect(rules.resolve({eaten_at: '2026-12-27T01:30:00+05:30'})).toEqual({
      food_day: '2026-12-26',
      eaten_at: '2026-12-27T01:30:00+05:30',
      meal: 'snack',
      assumed: ['food_day', 'meal'],
    });
  });

  it('assumes the calendar date from eaten_at with day_start 00:00', () => {
    const rules = rulesFor('2026-12-27T13:05:00+05:30', '00:00');
    expect(rules.resolveDay({eaten_at: '2026-12-27T01:30:00+05:30'})).toEqual({
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T01:30:00+05:30',
      assumed: ['food_day'],
    });
  });

  it('uses the present time for the present food day or calendar date', () => {
    const rules = rulesFor('2026-12-27T01:30:00+05:30', '04:00');
    expect(rules.resolveDay({food_day: '2026-12-26'})).toEqual({
      food_day: '2026-12-26',
      eaten_at: '2026-12-27T01:30:00+05:30',
      assumed: ['eaten_at'],
    });
    expect(rules.resolveDay({food_day: '2026-12-27'})).toEqual({
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T01:30:00+05:30',
      assumed: ['eaten_at'],
    });
    expect(rules.resolveDay({food_day: '2026-12-27', meal: 'dinner'})).toEqual({
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T01:30:00+05:30',
      assumed: ['eaten_at'],
    });
    expect(rules.resolveDay({food_day: '2026-12-20'})).toEqual({
      food_day: '2026-12-20',
      eaten_at: null,
      assumed: [],
    });
  });

  it('keeps the sent calendar date and assumes the present time', () => {
    const rules = rulesFor('2026-12-27T01:30:00+05:30', '04:00');
    expect(rules.resolve({food_day: '2026-12-27'})).toEqual({
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T01:30:00+05:30',
      meal: 'snack',
      assumed: ['eaten_at', 'meal'],
    });
  });

  it('uses the present time only for the present food day with day_start 00:00', () => {
    const rules = rulesFor('2026-12-27T01:30:00+05:30', '00:00');
    expect(rules.resolveDay({food_day: '2026-12-27'})).toEqual({
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T01:30:00+05:30',
      assumed: ['eaten_at'],
    });
    expect(rules.resolveDay({food_day: '2026-12-26'})).toEqual({
      food_day: '2026-12-26',
      eaten_at: null,
      assumed: [],
    });
  });

  it('uses the client meal, food day and time when all are sent', () => {
    const rules = rulesFor('2026-12-27T13:05:00+05:30', '04:00');
    expect(
      rules.resolve({
        food_day: '2026-12-20',
        eaten_at: '2026-12-21T12:00:00+05:30',
        meal: 'breakfast',
      }),
    ).toEqual({
      food_day: '2026-12-20',
      eaten_at: '2026-12-21T12:00:00+05:30',
      meal: 'breakfast',
      assumed: [],
    });
  });

  it('keeps a client meal and assumes only the missing food day', () => {
    const rules = rulesFor('2026-12-27T13:05:00+05:30', '04:00');
    expect(
      rules.resolve({
        eaten_at: '2026-12-27T05:30:00+05:30',
        meal: 'dinner',
      }),
    ).toEqual({
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T05:30:00+05:30',
      meal: 'dinner',
      assumed: ['food_day'],
    });
  });

  it('reads the settings on each call', () => {
    const clock = new FixedClock('2026-12-27T01:30:00+05:30');
    const settings = mutableSettings(
      settingsWith({
        day_start: '00:00',
        meal_times: [{time: '12:00', meal: 'lunch'}],
      }),
    );
    const rules = new ClockDayRules(clock, 'Asia/Kolkata', settings);
    expect(rules.today()).toBe('2026-12-27');
    expect(rules.resolve({}).meal).toBe('lunch');
    settings.set(
      settingsWith({
        day_start: '04:00',
        meal_times: [
          {time: '05:00', meal: 'breakfast'},
          {time: '19:00', meal: 'dinner'},
        ],
      }),
    );
    expect(rules.today()).toBe('2026-12-26');
    expect(rules.resolve({})).toEqual({
      food_day: '2026-12-26',
      eaten_at: '2026-12-27T01:30:00+05:30',
      meal: 'dinner',
      assumed: ['food_day', 'eaten_at', 'meal'],
    });
  });
});

describe('ClockDayRules meal lookup', () => {
  it('matches the old mealForHour with the defaults for each hour', () => {
    for (let hour = 0; hour < 24; hour += 1) {
      const text = String(hour).padStart(2, '0');
      const rules = new ClockDayRules(
        new FixedClock(`2026-12-27T${text}:30:00+05:30`),
        'Asia/Kolkata',
      );
      expect([hour, rules.resolve({}).meal]).toEqual([
        hour,
        oldMealForHour(hour),
      ]);
    }
  });

  it('uses the default meal at each start boundary', () => {
    const expected: Array<[string, Meal]> = [
      ['00:00', 'snack'],
      ['04:59', 'snack'],
      ['05:00', 'breakfast'],
      ['10:59', 'breakfast'],
      ['11:00', 'lunch'],
      ['15:59', 'lunch'],
      ['16:00', 'snack'],
      ['18:59', 'snack'],
      ['19:00', 'dinner'],
      ['23:59', 'dinner'],
    ];
    for (const [time, meal] of expected) {
      expect([time, mealAt(time, DEFAULT_USER_SETTINGS.meal_times)]).toEqual([
        time,
        meal,
      ]);
    }
  });

  it('continues the last start past midnight until the first start', () => {
    const mealTimes: MealStart[] = [
      {time: '19:00', meal: 'dinner'},
      {time: '05:00', meal: 'breakfast'},
      {time: '11:00', meal: 'lunch'},
      {time: '16:00', meal: 'snack'},
    ];
    const expected: Array<[string, Meal]> = [
      ['00:00', 'dinner'],
      ['04:59', 'dinner'],
      ['05:00', 'breakfast'],
      ['10:59', 'breakfast'],
      ['11:00', 'lunch'],
      ['15:59', 'lunch'],
      ['16:00', 'snack'],
      ['18:59', 'snack'],
      ['19:00', 'dinner'],
      ['23:59', 'dinner'],
    ];
    for (const [time, meal] of expected) {
      expect([time, mealAt(time, mealTimes)]).toEqual([time, meal]);
    }
  });

  it('uses a midnight snack start before the first meal', () => {
    const mealTimes: MealStart[] = [
      {time: '05:00', meal: 'breakfast'},
      {time: '12:00', meal: 'lunch'},
      {time: '00:00', meal: 'snack'},
      {time: '19:00', meal: 'dinner'},
    ];
    expect(mealAt('00:00', mealTimes)).toBe('snack');
    expect(mealAt('01:30', mealTimes)).toBe('snack');
    expect(mealAt('04:59', mealTimes)).toBe('snack');
    expect(mealAt('05:00', mealTimes)).toBe('breakfast');
    expect(mealAt('23:59', mealTimes)).toBe('dinner');
  });

  it('uses the only meal at every time', () => {
    const mealTimes: MealStart[] = [{time: '12:00', meal: 'lunch'}];
    for (const time of ['00:00', '11:59', '12:00', '23:59']) {
      expect([time, mealAt(time, mealTimes)]).toEqual([time, 'lunch']);
    }
  });

  it('uses repeated snack starts at different times', () => {
    const mealTimes: MealStart[] = [
      {time: '16:00', meal: 'snack'},
      {time: '03:00', meal: 'snack'},
      {time: '05:00', meal: 'breakfast'},
    ];
    expect(mealAt('04:00', mealTimes)).toBe('snack');
    expect(mealAt('05:00', mealTimes)).toBe('breakfast');
    expect(mealAt('17:00', mealTimes)).toBe('snack');
  });
});

describe('ClockDayRules daylight saving time', () => {
  it('uses day_start 00:00 on both Berlin change days', () => {
    expect(
      rulesWith(
        '2026-03-29T00:30:00Z',
        'Europe/Berlin',
        settingsWith({day_start: '00:00'}),
      ).today(),
    ).toBe('2026-03-29');
    expect(
      rulesWith(
        '2026-10-25T00:30:00Z',
        'Europe/Berlin',
        settingsWith({day_start: '00:00'}),
      ).today(),
    ).toBe('2026-10-25');
  });

  it('uses the Berlin local clock on the spring change day', () => {
    const beforeStart = rulesWith(
      '2026-03-29T01:30:00Z',
      'Europe/Berlin',
      settingsWith({day_start: '04:00'}),
    );
    expect(beforeStart.today()).toBe('2026-03-28');
    expect(beforeStart.resolve({eaten_at: '2026-03-29T01:30:00Z'})).toEqual({
      food_day: '2026-03-28',
      eaten_at: '2026-03-29T01:30:00Z',
      meal: 'snack',
      assumed: ['food_day', 'meal'],
    });
    const atStart = rulesWith(
      '2026-03-29T02:00:00Z',
      'Europe/Berlin',
      settingsWith({day_start: '04:00'}),
    );
    expect(atStart.today()).toBe('2026-03-29');
    expect(atStart.resolve({}).food_day).toBe('2026-03-29');
  });

  it('does not subtract hours from the Berlin spring instant', () => {
    const rules = rulesWith(
      '2026-03-29T02:30:00Z',
      'Europe/Berlin',
      settingsWith({day_start: '04:00'}),
    );
    expect(rules.today()).toBe('2026-03-29');
    expect(rules.resolve({}).food_day).toBe('2026-03-29');
  });

  it('uses the Berlin local clock on the fall change day', () => {
    for (const now of [
      '2026-10-25T00:30:00Z',
      '2026-10-25T01:30:00Z',
      '2026-10-25T02:30:00Z',
    ]) {
      const rules = rulesWith(
        now,
        'Europe/Berlin',
        settingsWith({day_start: '04:00'}),
      );
      expect([now, rules.today()]).toEqual([now, '2026-10-24']);
    }
    for (const now of ['2026-10-25T03:00:00Z', '2026-10-25T03:30:00Z']) {
      const rules = rulesWith(
        now,
        'Europe/Berlin',
        settingsWith({day_start: '04:00'}),
      );
      expect([now, rules.today()]).toEqual([now, '2026-10-25']);
    }
  });

  it('uses the New York local clock on both change days', () => {
    expect(
      rulesWith(
        '2026-03-08T06:30:00Z',
        'America/New_York',
        settingsWith({day_start: '04:00'}),
      ).today(),
    ).toBe('2026-03-07');
    expect(
      rulesWith(
        '2026-03-08T07:30:00Z',
        'America/New_York',
        settingsWith({day_start: '04:00'}),
      ).today(),
    ).toBe('2026-03-07');
    expect(
      rulesWith(
        '2026-03-08T08:00:00Z',
        'America/New_York',
        settingsWith({day_start: '04:00'}),
      ).today(),
    ).toBe('2026-03-08');
    expect(
      rulesWith(
        '2026-11-01T05:30:00Z',
        'America/New_York',
        settingsWith({day_start: '04:00'}),
      ).today(),
    ).toBe('2026-10-31');
    expect(
      rulesWith(
        '2026-11-01T06:30:00Z',
        'America/New_York',
        settingsWith({day_start: '04:00'}),
      ).today(),
    ).toBe('2026-10-31');
    expect(
      rulesWith(
        '2026-11-01T09:00:00Z',
        'America/New_York',
        settingsWith({day_start: '04:00'}),
      ).today(),
    ).toBe('2026-11-01');
  });

  it('assumes the Berlin fall food day from eaten_at', () => {
    const beforeStart = rulesWith(
      '2026-10-25T02:30:00Z',
      'Europe/Berlin',
      settingsWith({day_start: '04:00'}),
    );
    expect(beforeStart.resolve({eaten_at: '2026-10-25T02:30:00Z'})).toEqual({
      food_day: '2026-10-24',
      eaten_at: '2026-10-25T02:30:00Z',
      meal: 'snack',
      assumed: ['food_day', 'meal'],
    });
    const atStart = rulesWith(
      '2026-10-25T03:00:00Z',
      'Europe/Berlin',
      settingsWith({day_start: '04:00'}),
    );
    expect(atStart.resolve({eaten_at: '2026-10-25T03:00:00Z'})).toEqual({
      food_day: '2026-10-25',
      eaten_at: '2026-10-25T03:00:00Z',
      meal: 'snack',
      assumed: ['food_day', 'meal'],
    });
  });
});
