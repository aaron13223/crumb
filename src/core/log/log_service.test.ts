import {describe, expect, it} from 'vitest';
import {
  FIXED_NOW,
  FixedClock,
  memoryMain,
  nutrients,
} from '../../../tests/fixtures/core.ts';
import type {NewLogEntry} from '../contracts/log.ts';
import {CrumbError} from '../contracts/errors.ts';
import {SqliteLogService} from './log_service.ts';

function entry(changes: Partial<NewLogEntry> = {}): NewLogEntry {
  return {
    food_day: '2026-12-27',
    eaten_at: '2026-12-27T13:05:00+05:30',
    meal: 'lunch',
    name: 'Dal Tadka',
    amount: 1,
    unit: 'katori',
    grams: 150,
    nutrients: nutrients({
      kcal: 130,
      protein_g: 6.5,
      carbs_g: 14,
      fat_g: 5.5,
      fibre_g: 3,
      micros: {iron_mg: 2},
    }),
    food_key: 'demo:2',
    source: 'catalog',
    exact_words: 'dal tadka',
    flags: ['estimate'],
    ...changes,
  };
}

function codeOf(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error) {
    return error instanceof CrumbError ? error.code : undefined;
  }
  return undefined;
}

describe('SqliteLogService.add and get', () => {
  it('stores nutrients in columns and micros as JSON', () => {
    const db = memoryMain();
    const service = new SqliteLogService(db, new FixedClock());
    const [saved] = service.add([entry()]);

    expect(saved?.['id']).toMatch(/^entry:[a-z0-9]{10}$/);
    expect(saved?.['created_at']).toBe(new Date(FIXED_NOW).toISOString());
    expect(saved?.['updated_at']).toBe(new Date(FIXED_NOW).toISOString());
    expect(saved?.['deleted']).toBe(false);

    const row = db
      .prepare(
        'SELECT kcal, protein_g, micros_json, flags_json FROM log_entries WHERE id = ?',
      )
      .get(saved?.['id']) as {
      kcal: number;
      protein_g: number;
      micros_json: string;
      flags_json: string;
    };
    expect(row.kcal).toBe(130);
    expect(row.protein_g).toBe(6.5);
    expect(JSON.parse(row.micros_json)).toEqual({iron_mg: 2});
    expect(JSON.parse(row.flags_json)).toEqual(['estimate']);
    expect(service.get(saved?.['id'] ?? '')).toEqual(saved);
  });

  it('writes logged_from and log_group, and copies them as null', () => {
    const db = memoryMain();
    const service = new SqliteLogService(db, new FixedClock());
    const [saved] = service.add([
      entry({logged_from: 'meal:testmeal01', log_group: 'group12345'}),
    ]);
    const id = saved?.['id'] ?? '';
    const row = db
      .prepare('SELECT logged_from, log_group FROM log_entries WHERE id = ?')
      .get(id) as {logged_from: string | null; log_group: string | null};
    expect(row).toEqual({
      logged_from: 'meal:testmeal01',
      log_group: 'group12345',
    });

    const [plain] = service.add([entry()]);
    const plainRow = db
      .prepare('SELECT logged_from, log_group FROM log_entries WHERE id = ?')
      .get(plain?.['id'] ?? '') as {
      logged_from: string | null;
      log_group: string | null;
    };
    expect(plainRow).toEqual({logged_from: null, log_group: null});

    const [copied] = service.copy({
      entry_id: id,
      to_day: '2026-12-28',
      eaten_at: null,
    });
    const copiedRow = db
      .prepare('SELECT logged_from, log_group FROM log_entries WHERE id = ?')
      .get(copied?.['id'] ?? '') as {
      logged_from: string | null;
      log_group: string | null;
    };
    expect(copiedRow).toEqual({logged_from: null, log_group: null});
  });

  it('keeps a sent food day for a time after midnight', () => {
    const service = new SqliteLogService(memoryMain(), new FixedClock());
    const [saved] = service.add([
      entry({
        food_day: '2026-12-26',
        eaten_at: '2026-12-27T01:30:00+05:30',
      }),
    ]);
    expect(saved?.['food_day']).toBe('2026-12-26');
    expect(service.day('2026-12-26')).toHaveLength(1);
    expect(service.day('2026-12-27')).toEqual([]);
  });

  it('writes all entries or none', () => {
    const db = memoryMain();
    const service = new SqliteLogService(db, new FixedClock());
    expect(() =>
      service.add([entry({name: 'Good'}), entry({name: 'Bad', grams: 0})]),
    ).toThrow();
    const count = db.prepare('SELECT count(*) FROM log_entries').pluck().get();
    expect(count).toBe(0);
  });

  it('throws not_found for an unknown ID', () => {
    const service = new SqliteLogService(memoryMain(), new FixedClock());
    expect(codeOf(() => service.get('entry:missing00'))).toBe('not_found');
  });
});

describe('SqliteLogService.update', () => {
  it('keeps absent fields, keeps food day when only time changes, and clears nulls', () => {
    const db = memoryMain();
    const clock = new FixedClock();
    const service = new SqliteLogService(db, clock);
    const [saved] = service.add([entry()]);
    const id = saved?.['id'] ?? '';

    clock.set('2026-12-27T14:00:00+05:30');
    const renamed = service.update(id, {
      name: 'Dal',
      amount: undefined,
      eaten_at: '2026-12-28T01:30:00+05:30',
    });
    expect(renamed['name']).toBe('Dal');
    expect(renamed['amount']).toBe(1);
    expect(renamed['food_day']).toBe('2026-12-27');
    expect(renamed['eaten_at']).toBe('2026-12-28T01:30:00+05:30');
    expect(renamed['created_at']).toBe(saved?.['created_at']);
    expect(renamed['updated_at']).toBe(
      new Date('2026-12-27T14:00:00+05:30').toISOString(),
    );

    const cleared = service.update(id, {
      eaten_at: null,
      amount: null,
      unit: null,
      grams: null,
      food_key: null,
      exact_words: null,
    });
    expect(cleared['eaten_at']).toBeNull();
    expect(cleared['amount']).toBeNull();
    expect(cleared['unit']).toBeNull();
    expect(cleared['grams']).toBeNull();
    expect(cleared['food_key']).toBeNull();
    expect(cleared['exact_words']).toBeNull();
    expect(cleared['name']).toBe('Dal');
  });

  it('replaces the whole nutrients object when a patch has nutrients', () => {
    const service = new SqliteLogService(memoryMain(), new FixedClock());
    const [saved] = service.add([entry()]);
    const updated = service.update(saved?.['id'] ?? '', {
      nutrients: nutrients({carbs_g: 5, micros: {zinc_mg: 1}}),
    });
    expect(updated['nutrients']).toEqual(
      nutrients({carbs_g: 5, micros: {zinc_mg: 1}}),
    );
  });

  it('throws deleted for a deleted entry and not_found for a missing one', () => {
    const service = new SqliteLogService(memoryMain(), new FixedClock());
    const [saved] = service.add([entry()]);
    const id = saved?.['id'] ?? '';
    service.remove(id);
    expect(codeOf(() => service.update(id, {name: 'X'}))).toBe('deleted');
    expect(codeOf(() => service.update('entry:missing00', {name: 'X'}))).toBe(
      'not_found',
    );
  });
});

describe('SqliteLogService.copy', () => {
  it('copies one entry with stored values and a new ID', () => {
    const service = new SqliteLogService(memoryMain(), new FixedClock());
    const [saved] = service.add([entry()]);
    const [copied] = service.copy({
      entry_id: saved?.['id'],
      to_day: '2026-12-28',
      to_meal: 'dinner',
      eaten_at: '2026-12-28T20:00:00+05:30',
    });

    expect(copied?.['id']).not.toBe(saved?.['id']);
    const [keptMeal] = service.copy({
      entry_id: saved?.['id'],
      to_day: '2026-12-29',
      eaten_at: null,
    });
    expect(keptMeal?.meal).toBe('lunch');

    expect(copied).toMatchObject({
      food_day: '2026-12-28',
      meal: 'dinner',
      eaten_at: '2026-12-28T20:00:00+05:30',
      name: 'Dal Tadka',
      amount: 1,
      unit: 'katori',
      grams: 150,
      nutrients: saved?.['nutrients'],
      food_key: 'demo:2',
      source: 'catalog',
      exact_words: 'dal tadka',
      flags: ['estimate'],
      deleted: false,
    });
  });

  it('copies a meal or a day, keeps old meals, skips deleted rows, and handles a day copied onto itself', () => {
    const service = new SqliteLogService(memoryMain(), new FixedClock());
    const [breakfast] = service.add([
      entry({name: 'Eggs', meal: 'breakfast', eaten_at: null}),
      entry({name: 'Dal', meal: 'lunch'}),
      entry({name: 'Tea', meal: 'snack'}),
    ]);
    service.remove(breakfast?.['id'] ?? '');

    const mealCopy = service.copy({
      from_day: '2026-12-27',
      from_meal: 'lunch',
      to_day: '2026-12-28',
      eaten_at: null,
    });
    expect(mealCopy.map(item => item.name)).toEqual(['Dal']);
    expect(mealCopy[0]?.meal).toBe('lunch');

    const dayCopy = service.copy({
      from_day: '2026-12-27',
      to_day: '2026-12-28',
      eaten_at: null,
    });
    expect(dayCopy.map(item => item.name).sort()).toEqual(['Dal', 'Tea']);
    expect(service.day('2026-12-28')).toHaveLength(3);

    const sameDayCopy = service.copy({
      from_day: '2026-12-27',
      to_day: '2026-12-27',
      eaten_at: null,
    });
    expect(sameDayCopy).toHaveLength(2);
    expect(service.day('2026-12-27')).toHaveLength(4);
  });

  it('throws deleted for a deleted entry and not_found when nothing is copied', () => {
    const service = new SqliteLogService(memoryMain(), new FixedClock());
    const [saved] = service.add([entry()]);
    const id = saved?.['id'] ?? '';
    service.remove(id);
    expect(
      codeOf(() =>
        service.copy({entry_id: id, to_day: '2026-12-28', eaten_at: null}),
      ),
    ).toBe('deleted');
    expect(
      codeOf(() =>
        service.copy({
          from_day: '2026-12-27',
          to_day: '2026-12-28',
          eaten_at: null,
        }),
      ),
    ).toBe('not_found');
    expect(
      codeOf(() =>
        service.copy({
          entry_id: 'entry:missing00',
          to_day: '2026-12-28',
          eaten_at: null,
        }),
      ),
    ).toBe('not_found');
  });
});

describe('SqliteLogService.day', () => {
  it('sorts by meal, then real time with unknown last, then creation', () => {
    const clock = new FixedClock('2026-12-27T10:00:00+05:30');
    const service = new SqliteLogService(memoryMain(), clock);
    service.add([
      entry({
        name: 'dinner',
        meal: 'dinner',
        eaten_at: '2026-12-27T19:00:00+05:30',
      }),
      entry({
        name: 'lunch-late',
        meal: 'lunch',
        eaten_at: '2026-12-27T08:00:00Z',
      }),
      entry({
        name: 'lunch-early',
        meal: 'lunch',
        eaten_at: '2026-12-27T12:00:00+05:30',
      }),
      entry({name: 'lunch-unknown', meal: 'lunch', eaten_at: null}),
      entry({name: 'breakfast-unknown', meal: 'breakfast', eaten_at: null}),
      entry({
        name: 'breakfast-known',
        meal: 'breakfast',
        eaten_at: '2026-12-27T07:00:00+05:30',
      }),
    ]);
    clock.set('2026-12-27T10:01:00+05:30');
    service.add([
      entry({
        name: 'snack-first',
        meal: 'snack',
        eaten_at: '2026-12-27T16:00:00+05:30',
      }),
    ]);
    clock.set('2026-12-27T10:02:00+05:30');
    service.add([
      entry({
        name: 'snack-second',
        meal: 'snack',
        eaten_at: '2026-12-27T16:00:00+05:30',
      }),
    ]);

    expect(service.day('2026-12-27').map(item => item.name)).toEqual([
      'breakfast-known',
      'breakfast-unknown',
      'lunch-early',
      'lunch-late',
      'lunch-unknown',
      'snack-first',
      'snack-second',
      'dinner',
    ]);
  });

  it('uses insertion order when creation times are equal', () => {
    const service = new SqliteLogService(memoryMain(), new FixedClock());
    service.add([
      entry({name: 'first', eaten_at: null}),
      entry({name: 'second', eaten_at: null}),
    ]);
    expect(service.day('2026-12-27').map(item => item.name)).toEqual([
      'first',
      'second',
    ]);
  });

  it('leaves out deleted entries', () => {
    const service = new SqliteLogService(memoryMain(), new FixedClock());
    const [saved] = service.add([entry()]);
    service.remove(saved?.['id'] ?? '');
    expect(service.day('2026-12-27')).toEqual([]);
  });
});

describe('SqliteLogService.findEqual', () => {
  it('matches normalized name, day, meal, amount, unit and kcal, but not deleted rows', () => {
    const service = new SqliteLogService(memoryMain(), new FixedClock());
    const [saved] = service.add([
      entry({
        name: 'Café Bowl',
        amount: 2,
        unit: 'bowl',
        nutrients: nutrients({kcal: 100}),
      }),
    ]);
    const candidate = entry({
      name: 'CAFE BOWL',
      amount: 2,
      unit: 'bowl',
      nutrients: nutrients({kcal: 100}),
      food_key: 'own:other001',
    });
    expect(service.findEqual(candidate).map(item => item.id)).toEqual([
      saved?.['id'],
    ]);
    expect(service.findEqual(entry({...candidate, amount: 3}))).toEqual([]);
    expect(service.findEqual(entry({...candidate, unit: 'plate'}))).toEqual([]);
    expect(
      service.findEqual(
        entry({...candidate, nutrients: nutrients({kcal: 101})}),
      ),
    ).toEqual([]);
    expect(service.findEqual(entry({...candidate, meal: 'dinner'}))).toEqual(
      [],
    );

    service.remove(saved?.['id'] ?? '');
    expect(service.findEqual(candidate)).toEqual([]);
  });

  it('treats unknown amount, unit and kcal as equal only to unknown', () => {
    const service = new SqliteLogService(memoryMain(), new FixedClock());
    service.add([
      entry({
        amount: null,
        unit: null,
        nutrients: nutrients(),
      }),
    ]);
    const unknown = entry({
      amount: null,
      unit: null,
      nutrients: nutrients(),
    });
    expect(service.findEqual(unknown)).toHaveLength(1);
    expect(service.findEqual({...unknown, amount: 1})).toEqual([]);
  });
});

describe('SqliteLogService.remove and restore', () => {
  it('marks and restores the same ID', () => {
    const service = new SqliteLogService(memoryMain(), new FixedClock());
    const [saved] = service.add([entry()]);
    const id = saved?.['id'] ?? '';
    expect(service.remove(id)).toBe(true);
    expect(service.remove(id)).toBe(false);
    expect(service.get(id).deleted).toBe(true);
    expect(service.restore(id)).toBe(true);
    expect(service.restore(id)).toBe(false);
    expect(service.get(id).deleted).toBe(false);
    expect(service.remove('entry:missing00')).toBe(false);
    expect(service.restore('entry:missing00')).toBe(false);
  });
});
