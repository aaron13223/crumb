import {describe, expect, it} from 'vitest';
import {DEFAULT_SETTINGS, type Settings} from '../contracts/platform.ts';
import {CrumbError} from '../contracts/errors.ts';
import {FixedClock, memoryMain} from '../../../tests/fixtures/core.ts';
import {SqliteWaterService} from './water_service.ts';

const DAY = '2026-12-27';
const NEXT_DAY = '2026-12-28';

function makeService(settings: Settings = DEFAULT_SETTINGS) {
  const db = memoryMain();
  const clock = new FixedClock();
  const service = new SqliteWaterService(db, clock, settings);
  return {db, clock, service};
}

function errorCode(action: () => unknown): string | null {
  try {
    action();
    return null;
  } catch (error) {
    return error instanceof CrumbError ? error.code : null;
  }
}

describe('SqliteWaterService.toMl', () => {
  it('converts ml, l, glass and bottle', () => {
    const {service} = makeService();
    expect(service.toMl(250, 'ml')).toBe(250);
    expect(service.toMl(1.5, 'l')).toBe(1500);
    expect(service.toMl(2, 'glass')).toBe(500);
    expect(service.toMl(2, 'bottle')).toBe(2000);
  });

  it('uses the settings for glass and bottle sizes', () => {
    const {service} = makeService({
      ...DEFAULT_SETTINGS,
      glassMl: 300,
      bottleMl: 750,
    });
    expect(service.toMl(2, 'glass')).toBe(600);
    expect(service.toMl(2, 'bottle')).toBe(1500);
  });

  it('throws unknown_unit for any other unit', () => {
    const {service} = makeService();
    expect(errorCode(() => service.toMl(1, 'cup'))).toBe('unknown_unit');
    expect(() => service.toMl(1, 'cup')).toThrow(/Use ml, l, glass or bottle/);
  });
});

describe('SqliteWaterService.isPlainWater', () => {
  it.each([
    'water',
    'plain water',
    'cold water',
    'warm water',
    'hot water',
    'mineral water',
    'drinking water',
    'tap water',
    'paani',
    'pani',
    '2 glasses of water',
    'a bottle of water',
    '500ml water',
  ])('counts %s', words => {
    const {service} = makeService();
    expect(service.isPlainWater(words)).toBe(true);
  });

  it.each([
    'coconut water',
    'lemon water',
    'soda',
    'tea',
    'watermelon',
    'pani puri',
    'water with lemon',
    'coffee',
  ])('does not count %s', words => {
    const {service} = makeService();
    expect(service.isPlainWater(words)).toBe(false);
  });
});

describe('SqliteWaterService writes', () => {
  it('adds entries with water IDs and returns the day total', () => {
    const {service} = makeService();
    const first = service.add({
      food_day: DAY,
      eaten_at: null,
      ml: 250,
      exact_words: '1 glass',
    });
    const second = service.add({
      food_day: DAY,
      eaten_at: '2026-12-27T08:00:00+05:30',
      ml: 500,
      exact_words: null,
    });
    expect(first.id).toMatch(/^water:[a-z0-9]{10}$/);
    expect(first.deleted).toBe(false);
    expect(service.get(first.id)).toEqual(first);
    expect(service.day(DAY)).toEqual([second, first]);
    expect(service.total(DAY)).toBe(750);
  });

  it('returns null when no water is logged, never 0', () => {
    const {service} = makeService();
    expect(service.total(DAY)).toBeNull();
    service.add({
      food_day: DAY,
      eaten_at: null,
      ml: 250,
      exact_words: null,
    });
    expect(service.total(NEXT_DAY)).toBeNull();
  });

  it('updates amount, day, time and words', () => {
    const {clock, service} = makeService();
    const entry = service.add({
      food_day: DAY,
      eaten_at: null,
      ml: 250,
      exact_words: 'a glass',
    });
    clock.set('2026-12-27T13:10:00+05:30');
    const updated = service.update(entry.id, {
      food_day: NEXT_DAY,
      eaten_at: '2026-12-28T07:00:00+05:30',
      ml: 300,
      exact_words: null,
    });
    expect(updated).toMatchObject({
      id: entry.id,
      food_day: NEXT_DAY,
      eaten_at: '2026-12-28T07:00:00+05:30',
      ml: 300,
      exact_words: null,
    });
    expect(service.day(DAY)).toEqual([]);
    expect(service.day(NEXT_DAY)).toEqual([updated]);
    expect(service.total(DAY)).toBeNull();
    expect(service.total(NEXT_DAY)).toBe(300);
  });

  it('throws not_found for an unknown entry', () => {
    const {service} = makeService();
    expect(errorCode(() => service.get('water:missing000'))).toBe('not_found');
    expect(errorCode(() => service.update('water:missing000', {ml: 1}))).toBe(
      'not_found',
    );
  });

  it('throws deleted when writing to a deleted entry', () => {
    const {service} = makeService();
    const entry = service.add({
      food_day: DAY,
      eaten_at: null,
      ml: 250,
      exact_words: null,
    });
    expect(service.remove(entry.id)).toBe(true);
    expect(errorCode(() => service.update(entry.id, {ml: 300}))).toBe(
      'deleted',
    );
    expect(errorCode(() => service.copy(entry.id, NEXT_DAY, null))).toBe(
      'deleted',
    );
  });
});

describe('SqliteWaterService delete and restore', () => {
  it('hides deleted entries from a day and total, then restores them', () => {
    const {service} = makeService();
    const entry = service.add({
      food_day: DAY,
      eaten_at: null,
      ml: 250,
      exact_words: null,
    });
    expect(service.remove(entry.id)).toBe(true);
    expect(service.remove(entry.id)).toBe(false);
    expect(service.get(entry.id).deleted).toBe(true);
    expect(service.day(DAY)).toEqual([]);
    expect(service.total(DAY)).toBeNull();
    expect(service.restore(entry.id)).toBe(true);
    expect(service.restore(entry.id)).toBe(false);
    expect(service.get(entry.id).deleted).toBe(false);
    expect(service.day(DAY)).toHaveLength(1);
    expect(service.total(DAY)).toBe(250);
  });

  it('returns false for unknown entries on remove and restore', () => {
    const {service} = makeService();
    expect(service.remove('water:missing000')).toBe(false);
    expect(service.restore('water:missing000')).toBe(false);
  });
});

describe('SqliteWaterService copies', () => {
  it('copies one entry with a new ID and the requested day and time', () => {
    const {service} = makeService();
    const entry = service.add({
      food_day: DAY,
      eaten_at: '2026-12-27T08:00:00+05:30',
      ml: 400,
      exact_words: '2 glasses',
    });
    const copy = service.copy(entry.id, NEXT_DAY, '2026-12-28T09:00:00+05:30');
    expect(copy.id).not.toBe(entry.id);
    expect(copy).toMatchObject({
      food_day: NEXT_DAY,
      eaten_at: '2026-12-28T09:00:00+05:30',
      ml: 400,
      exact_words: '2 glasses',
      deleted: false,
    });
    expect(service.day(DAY)).toEqual([entry]);
    expect(service.day(NEXT_DAY)).toEqual([copy]);
    expect(errorCode(() => service.copy('water:missing000', DAY, null))).toBe(
      'not_found',
    );
  });

  it('copies a day, skipping deleted entries and giving new IDs', () => {
    const {service} = makeService();
    const first = service.add({
      food_day: DAY,
      eaten_at: '2026-12-27T08:00:00+05:30',
      ml: 250,
      exact_words: 'glass one',
    });
    const deleted = service.add({
      food_day: DAY,
      eaten_at: null,
      ml: 500,
      exact_words: 'bottle',
    });
    const third = service.add({
      food_day: DAY,
      eaten_at: '2026-12-27T09:00:00+05:30',
      ml: 300,
      exact_words: 'glass two',
    });
    service.remove(deleted.id);
    const copies = service.copyDay(DAY, NEXT_DAY);
    expect(copies).toHaveLength(2);
    const originalIds = new Set([first.id, third.id, deleted.id]);
    expect(copies.every(copy => !originalIds.has(copy.id))).toBe(true);
    expect(new Set(copies.map(copy => copy.id)).size).toBe(2);
    expect(copies).toMatchObject([
      {
        food_day: NEXT_DAY,
        eaten_at: first.eaten_at,
        ml: first.ml,
        exact_words: first.exact_words,
        deleted: false,
      },
      {
        food_day: NEXT_DAY,
        eaten_at: third.eaten_at,
        ml: third.ml,
        exact_words: third.exact_words,
        deleted: false,
      },
    ]);
    expect(service.day(DAY)).toEqual([first, third]);
    expect(service.day(NEXT_DAY)).toEqual(copies);
    expect(service.total(NEXT_DAY)).toBe(550);
    expect(service.copyDay('2026-12-01', NEXT_DAY)).toEqual([]);
  });

  it('moves known times with the callback and keeps an unknown time null', () => {
    const {service} = makeService();
    const first = service.add({
      food_day: DAY,
      eaten_at: '2026-12-27T08:00:00+05:30',
      ml: 250,
      exact_words: 'glass one',
    });
    const late = service.add({
      food_day: DAY,
      eaten_at: '2026-12-27T20:00:00+05:30',
      ml: 200,
      exact_words: 'glass two',
    });
    const unknown = service.add({
      food_day: DAY,
      eaten_at: null,
      ml: 300,
      exact_words: 'glass three',
    });
    const calls: string[] = [];
    const copies = service.copyDay(DAY, NEXT_DAY, old => {
      calls.push(old);
      return old === late.eaten_at ? null : '2026-12-28T08:00:00+05:30';
    });
    expect(calls).toEqual([first.eaten_at, late.eaten_at]);
    expect(copies).toMatchObject([
      {
        food_day: NEXT_DAY,
        eaten_at: '2026-12-28T08:00:00+05:30',
        ml: 250,
      },
      {food_day: NEXT_DAY, eaten_at: null, ml: 200},
      {food_day: NEXT_DAY, eaten_at: null, ml: 300},
    ]);
    expect(unknown.eaten_at).toBeNull();
  });
});
