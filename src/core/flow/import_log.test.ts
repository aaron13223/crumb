import {createHash} from 'node:crypto';
import {describe, expect, it} from 'vitest';
import {importLogInputSchema} from '../../schemas/import_log.ts';
import {getLogInputSchema} from '../../schemas/log.ts';
import type {CrumbDeps} from './flow_types.ts';
import {crumbError, setupFlow} from './test_helpers.ts';

const DAY = '2026-12-27';
const PAST_DAY = '2026-12-26';

type App = ReturnType<typeof setupFlow>['app'];
type Main = ReturnType<typeof setupFlow>['main'];

function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return `[${value
      .map(item => (item === undefined ? 'null' : canonicalJson(item)))
      .join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter(key => record[key] !== undefined)
      .sort();
    const pairs = keys.map(
      key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`,
    );
    return `{${pairs.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function hashOf(entry: Record<string, unknown>): string {
  const content: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entry)) {
    if (key !== 'client_id') content[key] = value;
  }
  return createHash('sha256').update(canonicalJson(content)).digest('hex');
}

function input(entries: unknown[], extra: Record<string, unknown> = {}) {
  return importLogInputSchema.parse({entries, ...extra});
}

function food(clientId: string, changes: Record<string, unknown> = {}) {
  return {
    client_id: clientId,
    food_key: 'demo:1',
    amount: 1,
    unit: 'katori',
    food_day: PAST_DAY,
    meal: 'lunch',
    ...changes,
  };
}

function count(main: Main, table: string): number {
  return main.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number;
}

function dependenciesOf(app: App): CrumbDeps {
  return (app as unknown as {readonly deps: CrumbDeps}).deps;
}

function failSearches(app: App): void {
  const search = dependenciesOf(app).search as unknown as {
    search: (value: unknown) => unknown;
  };
  search.search = () => {
    throw new Error('search was called');
  };
}

describe('importLog existing entries', () => {
  it('records the hash of the entry without client_id', () => {
    const {app, main} = setupFlow();
    const out = app.importLog(
      input([
        {
          client_id: 'client-1',
          water: {unit: 'ml', amount: 250},
          food_day: DAY,
          exact_words: 'one glass',
        },
      ]),
    );
    expect(out.written).toBe(true);
    expect(out.results[0]?.status).toBe('added');
    expect(out.food_days).toEqual([DAY]);
    const stored = main
      .prepare('SELECT entry_hash FROM import_ids WHERE client_id = ?')
      .pluck()
      .get('client-1');
    expect(stored).toBe(
      hashOf({
        water: {amount: 250, unit: 'ml'},
        food_day: DAY,
        exact_words: 'one glass',
      }),
    );
  });

  it('finds known client IDs before a search and reports already_there', () => {
    const {app, main} = setupFlow();
    const entry = food('known-1');
    const first = app.importLog(input([entry]));
    expect(first.written).toBe(true);
    const rowIds = first.results[0]?.row_ids ?? [];
    expect(rowIds).toHaveLength(1);
    failSearches(app);
    const second = app.importLog(input([entry]));
    expect(second.written).toBe(false);
    expect(second.added).toBe(0);
    expect(second.already_there).toBe(1);
    expect(second.problems).toBe(0);
    expect(second.food_days).toEqual([]);
    expect(second.results[0]).toMatchObject({
      status: 'already_there',
      row_ids: rowIds,
      error: null,
    });
    expect(count(main, 'log_entries')).toBe(1);
    expect(count(main, 'import_ids')).toBe(1);
    expect(count(main, 'import_rows')).toBe(1);
  });

  it('reports an error when a known client ID has other contents', () => {
    const {app, main} = setupFlow();
    app.importLog(input([food('known-1', {amount: 1})]));
    const second = app.importLog(input([food('known-1', {amount: 2})]));
    expect(second.written).toBe(false);
    expect(second.added).toBe(0);
    expect(second.already_there).toBe(0);
    expect(second.problems).toBe(1);
    expect(second.results[0]?.status).toBe('error');
    expect(second.results[0]?.row_ids).toEqual([]);
    expect(second.results[0]?.error?.code).toBe('invalid_input');
    expect(second.results[0]?.error?.message).toMatch(/other contents/);
    expect(second.results[0]?.error?.message).toMatch(/new client_id/);
    expect(count(main, 'log_entries')).toBe(1);
    expect(count(main, 'import_ids')).toBe(1);
    expect(count(main, 'import_rows')).toBe(1);
  });

  it('keeps a deleted entry as already_there', () => {
    const {app, main} = setupFlow();
    const entry = food('deleted-1');
    const first = app.importLog(input([entry]));
    const rowId = first.results[0]?.row_ids[0] ?? '';
    expect(rowId).toMatch(/^entry:/);
    app.deleteItem({id: rowId});
    const second = app.importLog(input([entry]));
    expect(second.written).toBe(false);
    expect(second.problems).toBe(0);
    expect(second.results[0]).toMatchObject({
      status: 'already_there',
      row_ids: [rowId],
      error: null,
    });
    const deleted = main
      .prepare('SELECT deleted_at FROM log_entries WHERE id = ?')
      .pluck()
      .get(rowId);
    expect(deleted).not.toBeNull();
    expect(count(main, 'log_entries')).toBe(1);
  });

  it('reports repeated client IDs as errors for the second and later ones', () => {
    const {app, main} = setupFlow();
    const out = app.importLog(
      input([
        food('same-id', {amount: 1}),
        food('same-id', {amount: 2}),
        food('same-id', {amount: 3}),
      ]),
    );
    expect(out.written).toBe(false);
    expect(out.added).toBe(1);
    expect(out.problems).toBe(2);
    expect(out.results.map(result => result.status)).toEqual([
      'added',
      'error',
      'error',
    ]);
    expect(out.results[1]?.error?.code).toBe('invalid_input');
    expect(out.results[1]?.error?.message).toMatch(/repeated/);
    expect(out.results[2]?.error?.message).toMatch(/repeated/);
    expect(out.results[0]?.row_ids).toEqual([]);
    expect(count(main, 'log_entries')).toBe(0);
  });

  it('does not count known IDs against the 50 words limit', () => {
    const {app, main} = setupFlow();
    const entries = Array.from({length: 51}, (_value, index) => ({
      client_id: `known-${index}`,
      words: 'dal',
      amount: 1,
      unit: 'katori',
      food_day: PAST_DAY,
      meal: 'lunch',
    }));
    const hash = hashOf(entries[0] ?? {});
    main.transaction(() => {
      const insert = main.prepare(
        'INSERT INTO import_ids (client_id, entry_hash, created_at) VALUES (?, ?, ?)',
      );
      for (const entry of entries) {
        insert.run(entry.client_id, hash, '2026-12-27T00:00:00.000Z');
      }
    })();
    failSearches(app);
    const out = app.importLog(input(entries));
    expect(out.written).toBe(false);
    expect(out.already_there).toBe(51);
    expect(out.problems).toBe(0);
    expect(out.results.every(result => result.status === 'already_there')).toBe(
      true,
    );
  });
});

describe('importLog entry checks', () => {
  it('keeps positions when entries have errors and an unsure search', () => {
    const {app, main} = setupFlow();
    const out = app.importLog(
      input([
        food('ok-1', {food_day: '2026-12-25'}),
        {client_id: 'missing-time', food_key: 'demo:1'},
        {
          client_id: 'ok-water',
          water: {amount: 1, unit: 'glass'},
          food_day: PAST_DAY,
        },
        food('missing-food', {food_key: 'demo:999'}),
        {
          client_id: 'unsure',
          words: 'cluckers',
          food_day: PAST_DAY,
          meal: 'lunch',
        },
        {
          client_id: 'no-meal',
          food_key: 'demo:1',
          food_day: PAST_DAY,
        },
        food('ok-2', {food_day: '2026-12-24'}),
      ]),
    );
    expect(out.written).toBe(false);
    expect(out.added).toBe(3);
    expect(out.already_there).toBe(0);
    expect(out.problems).toBe(4);
    expect(out.results.map(result => result.index)).toEqual([
      0, 1, 2, 3, 4, 5, 6,
    ]);
    expect(out.results.map(result => result.status)).toEqual([
      'added',
      'error',
      'added',
      'error',
      'unsure',
      'error',
      'added',
    ]);
    expect(out.results[1]?.error?.code).toBe('invalid_input');
    expect(out.results[3]?.error?.code).toBe('not_found');
    expect(out.results[5]?.error?.code).toBe('meal_required');
    expect(out.results[4]?.not_sure_because.length).toBeGreaterThan(0);
    expect(out.results[4]?.candidates.length).toBe(3);
    expect(out.results[0]?.row_ids).toEqual([]);
    expect(out.results[2]?.row_ids).toEqual([]);
    expect(out.results[6]?.row_ids).toEqual([]);
    expect(out.food_days).toEqual(['2026-12-24', '2026-12-25', '2026-12-26']);
    expect(count(main, 'log_entries')).toBe(0);
    expect(count(main, 'water_entries')).toBe(0);
    expect(count(main, 'import_ids')).toBe(0);
    expect(count(main, 'import_rows')).toBe(0);
    expect(count(main, 'learned_names')).toBe(0);
  });

  it('rejects a water entry with food fields or meal', () => {
    const {app} = setupFlow();
    const out = app.importLog(
      input([
        {
          client_id: 'water-meal',
          water: {amount: 1, unit: 'glass'},
          food_day: PAST_DAY,
          meal: 'lunch',
        },
        {
          client_id: 'water-words',
          water: {amount: 1, unit: 'glass'},
          food_day: PAST_DAY,
          words: 'dal',
        },
        {
          client_id: 'water-name',
          water: {amount: 1, unit: 'glass'},
          food_day: PAST_DAY,
          name: 'Dal',
        },
        {
          client_id: 'water-amount',
          water: {amount: 1, unit: 'glass'},
          food_day: PAST_DAY,
          amount: 1,
        },
        {
          client_id: 'water-ok',
          water: {amount: 1, unit: 'glass'},
          food_day: PAST_DAY,
          exact_words: 'one glass',
        },
      ]),
    );
    expect(out.results.map(result => result.status)).toEqual([
      'error',
      'error',
      'error',
      'error',
      'added',
    ]);
    expect(out.problems).toBe(4);
    expect(out.written).toBe(false);
  });

  it('rejects entries that are not water or food', () => {
    const {app, main} = setupFlow();
    const out = app.importLog(
      input([
        {client_id: 'none', food_day: PAST_DAY, meal: 'lunch'},
        {
          client_id: 'name-only',
          food_day: PAST_DAY,
          meal: 'lunch',
          name: 'Toast',
        },
        {
          client_id: 'nutrients-only',
          food_day: PAST_DAY,
          meal: 'lunch',
          nutrients: {kcal: 100},
        },
      ]),
    );
    expect(out.results.map(result => result.status)).toEqual([
      'error',
      'error',
      'error',
    ]);
    expect(out.problems).toBe(3);
    expect(count(main, 'log_entries')).toBe(0);
  });

  it('rejects a future time and a future food day', () => {
    const {app, main} = setupFlow();
    const out = app.importLog(
      input([
        {
          client_id: 'future-time',
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          eaten_at: '2026-12-27T13:06:00+05:30',
        },
        {
          client_id: 'future-day',
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          food_day: '2026-12-28',
          meal: 'lunch',
        },
        {
          client_id: 'now-time',
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          eaten_at: '2026-12-27T13:05:00+05:30',
        },
      ]),
    );
    expect(out.results.map(result => result.status)).toEqual([
      'error',
      'error',
      'added',
    ]);
    expect(out.results[0]?.error?.message).toMatch(/later than now/);
    expect(out.results[1]?.error?.message).toMatch(/after today/);
    expect(out.added).toBe(1);
    expect(out.problems).toBe(2);
    expect(count(main, 'log_entries')).toBe(0);
  });
});

describe('importLog time, water and nutrient values', () => {
  it('gives the usual time, not later than now, to an entry on today', () => {
    const {app, main} = setupFlow();
    const out = app.importLog(
      input([
        {
          client_id: 'today-food',
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          food_day: DAY,
          meal: 'lunch',
        },
        {
          client_id: 'today-water',
          water: {amount: 1, unit: 'glass'},
          food_day: DAY,
        },
      ]),
    );
    expect(out.written).toBe(true);
    expect(out.added).toBe(2);
    expect(out.food_days).toEqual([DAY]);
    const eaten = main
      .prepare('SELECT eaten_at, time_assumed FROM log_entries')
      .all();
    // The usual lunch time, 13:30, is later than now.
    expect(eaten).toEqual([
      {eaten_at: '2026-12-27T13:05:00+05:30', time_assumed: 1},
    ]);
    const waterEaten = main
      .prepare('SELECT eaten_at, time_assumed FROM water_entries')
      .all();
    expect(waterEaten).toEqual([
      {eaten_at: '2026-12-27T12:00:00+05:30', time_assumed: 1},
    ]);
  });

  it('uses resolve when eaten_at is present', () => {
    const {app, main} = setupFlow();
    const out = app.importLog(
      input([
        {
          client_id: 'time-food',
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          eaten_at: '2026-12-26T10:00:00+05:30',
        },
        {
          client_id: 'time-water',
          water: {amount: 250, unit: 'ml'},
          eaten_at: '2026-12-26T20:00:00+05:30',
        },
      ]),
    );
    expect(out.written).toBe(true);
    expect(out.food_days).toEqual([PAST_DAY]);
    const foodRow = main
      .prepare('SELECT food_day, eaten_at, meal FROM log_entries')
      .get() as {food_day: string; eaten_at: string; meal: string};
    expect(foodRow).toEqual({
      food_day: PAST_DAY,
      eaten_at: '2026-12-26T10:00:00+05:30',
      meal: 'breakfast',
    });
    const waterRow = main
      .prepare('SELECT food_day, eaten_at FROM water_entries')
      .get() as {food_day: string; eaten_at: string};
    expect(waterRow).toEqual({
      food_day: PAST_DAY,
      eaten_at: '2026-12-26T20:00:00+05:30',
    });
  });

  it('keeps null nutrients as null', () => {
    const {app, main} = setupFlow();
    const out = app.importLog(
      input([
        {
          client_id: 'null-nutrients',
          name: 'Mystery Food',
          amount: 1,
          unit: 'serving',
          nutrients: {kcal: null, protein_g: 5, carbs_g: null},
          food_day: PAST_DAY,
          meal: 'lunch',
        },
      ]),
    );
    expect(out.written).toBe(true);
    expect(out.results[0]?.status).toBe('added');
    const row = main
      .prepare('SELECT kcal, protein_g, carbs_g, fat_g FROM log_entries')
      .get() as {
      kcal: number | null;
      protein_g: number | null;
      carbs_g: number | null;
      fat_g: number | null;
    };
    expect(row).toEqual({
      kcal: null,
      protein_g: 5,
      carbs_g: null,
      fat_g: null,
    });
  });

  it('imports water and records complete row IDs', () => {
    const {app, main} = setupFlow();
    const out = app.importLog(
      input([
        {
          client_id: 'water-1',
          water: {amount: 2, unit: 'glass'},
          food_day: PAST_DAY,
          exact_words: 'two glasses',
        },
      ]),
    );
    expect(out.written).toBe(true);
    expect(out.food_days).toEqual([PAST_DAY]);
    const rowIds = out.results[0]?.row_ids ?? [];
    expect(rowIds).toHaveLength(1);
    expect(rowIds[0]).toMatch(/^water:/);
    const row = main
      .prepare('SELECT id, ml, exact_words FROM water_entries')
      .get() as {id: string; ml: number; exact_words: string | null};
    expect(row).toEqual({
      id: rowIds[0],
      ml: 500,
      exact_words: 'two glasses',
    });
    const stored = main
      .prepare(
        'SELECT r.row_id FROM import_rows r JOIN import_ids i ON i.client_id = r.client_id WHERE i.client_id = ? ORDER BY r.position',
      )
      .pluck()
      .all('water-1');
    expect(stored).toEqual(rowIds);
  });
});

describe('importLog writes and learning', () => {
  it('gives made_by null to imported food and water', () => {
    const {app} = setupFlow();
    app.importLog(
      input([
        food('made-food'),
        {
          client_id: 'made-water',
          water: {amount: 1, unit: 'glass'},
          food_day: PAST_DAY,
        },
      ]),
    );
    const log = app.getLog(getLogInputSchema.parse({from: PAST_DAY}));
    expect([...log.entries, ...log.water].map(entry => entry.made_by)).toEqual([
      null,
      null,
    ]);
  });

  it('scales a food to a stated kcal', () => {
    const {app} = setupFlow();
    const entry = {
      client_id: 'scaled-1',
      food_key: 'demo:35',
      unit: 'piece',
      scale_to_kcal: 372,
      food_day: PAST_DAY,
      meal: 'lunch',
    };
    expect(app.importLog(input([entry])).added).toBe(1);
    expect(app.importLog(input([entry])).already_there).toBe(1);
    const log = app.getLog(getLogInputSchema.parse({from: PAST_DAY}));
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0]).toMatchObject({amount: 2, nutrients: {kcal: 372}});
  });

  it('writes a saved meal as several rows with one log group', () => {
    const {app, main} = setupFlow();
    const meal = app.saveMeal({
      name: 'Two Food Meal',
      items: [
        {food_key: 'demo:1', amount: 100, unit: 'g'},
        {food_key: 'demo:2', amount: 100, unit: 'g'},
      ],
    });
    const entries = [
      {
        client_id: 'meal-entry',
        food_key: meal.id,
        amount: 1,
        unit: 'serving',
        food_day: PAST_DAY,
        meal: 'dinner',
      },
      food('single-entry'),
    ];
    const first = app.importLog(input(entries));
    expect(first.written).toBe(true);
    expect(first.results[0]?.row_ids).toHaveLength(2);
    expect(first.results[1]?.row_ids).toHaveLength(1);
    const rows = main
      .prepare(
        'SELECT id, log_group, logged_from, source FROM log_entries ORDER BY rowid',
      )
      .all() as {
      id: string;
      log_group: string | null;
      logged_from: string | null;
      source: string;
    }[];
    expect(rows).toHaveLength(3);
    expect(rows[0]?.log_group).not.toBeNull();
    expect(rows[0]?.log_group).toBe(rows[1]?.log_group);
    expect(rows[2]?.log_group).not.toBeNull();
    expect(rows[2]?.log_group).not.toBe(rows[0]?.log_group);
    expect(rows.map(row => row.logged_from)).toEqual([meal.id, meal.id, null]);
    const storedMealRows = main
      .prepare(
        'SELECT row_id FROM import_rows WHERE client_id = ? ORDER BY position',
      )
      .pluck()
      .all('meal-entry');
    expect(storedMealRows).toEqual(first.results[0]?.row_ids);
    const second = app.importLog(input(entries));
    expect(second.written).toBe(false);
    expect(second.already_there).toBe(2);
    expect(second.results[0]?.row_ids).toEqual(first.results[0]?.row_ids);
    expect(second.results[1]?.row_ids).toEqual(first.results[1]?.row_ids);
    expect(count(main, 'log_entries')).toBe(3);
  });

  it('learns names only when learn is true', () => {
    const {app, main} = setupFlow();
    const entry = {
      client_id: 'learn-1',
      words: 'dal',
      amount: 1,
      unit: 'katori',
      food_day: PAST_DAY,
      meal: 'lunch',
    };
    const off = app.importLog(input([entry], {learn: false}));
    expect(off.written).toBe(true);
    expect(count(main, 'learned_names')).toBe(0);
    const on = app.importLog(
      input([{...entry, client_id: 'learn-2'}], {learn: true}),
    );
    expect(on.written).toBe(true);
    expect(count(main, 'learned_names')).toBe(1);
    const rows = main
      .prepare('SELECT words, food_key FROM learned_names')
      .all();
    expect(rows).toEqual([{words: 'dal', food_key: 'demo:1'}]);
  });

  it('does not teach names when another entry has a problem', () => {
    const {app, main} = setupFlow();
    const out = app.importLog(
      input(
        [
          {
            client_id: 'word-1',
            words: 'dal',
            amount: 1,
            unit: 'katori',
            food_day: PAST_DAY,
            meal: 'lunch',
          },
          {client_id: 'bad-1', food_key: 'demo:1'},
        ],
        {learn: true},
      ),
    );
    expect(out.written).toBe(false);
    expect(out.results[0]?.status).toBe('added');
    expect(out.results[1]?.status).toBe('error');
    expect(count(main, 'learned_names')).toBe(0);
    expect(count(main, 'log_entries')).toBe(0);
  });

  it('does not write during a dry run and keeps learned names', () => {
    const {app, main} = setupFlow();
    const seed = app.importLog(
      input(
        [
          {
            client_id: 'dry-seed',
            words: 'dal',
            amount: 1,
            unit: 'katori',
            food_day: PAST_DAY,
            meal: 'lunch',
          },
        ],
        {learn: true},
      ),
    );
    expect(seed.written).toBe(true);
    const seedRowId = seed.results[0]?.row_ids[0] ?? '';
    const before = {
      log: count(main, 'log_entries'),
      water: count(main, 'water_entries'),
      ids: count(main, 'import_ids'),
      rows: count(main, 'import_rows'),
      learned: count(main, 'learned_names'),
    };
    const learnedBefore = main
      .prepare('SELECT words, food_key, uses FROM learned_names ORDER BY words')
      .all();
    const out = app.importLog(
      input(
        [
          {
            client_id: 'dry-water',
            water: {amount: 1, unit: 'glass'},
            food_day: '2026-12-25',
          },
          {
            client_id: 'dry-word',
            words: 'dal',
            amount: 1,
            unit: 'katori',
            food_day: PAST_DAY,
            meal: 'lunch',
          },
        ],
        {dry_run: true, learn: true},
      ),
    );
    expect(out.written).toBe(false);
    expect(out.dry_run).toBe(true);
    expect(out.added).toBe(2);
    expect(out.problems).toBe(0);
    expect(out.results.map(result => result.status)).toEqual([
      'added',
      'added',
    ]);
    expect(out.results.map(result => result.row_ids)).toEqual([[], []]);
    expect(out.results[1]?.notes).toEqual([
      `Possible duplicate of ${seedRowId}`,
    ]);
    expect(out.food_days).toEqual(['2026-12-25', PAST_DAY]);
    expect({
      log: count(main, 'log_entries'),
      water: count(main, 'water_entries'),
      ids: count(main, 'import_ids'),
      rows: count(main, 'import_rows'),
      learned: count(main, 'learned_names'),
    }).toEqual(before);
    expect(
      main
        .prepare(
          'SELECT words, food_key, uses FROM learned_names ORDER BY words',
        )
        .all(),
    ).toEqual(learnedBefore);
  });

  it('writes new entries and leaves already_there rows alone', () => {
    const {app, main} = setupFlow();
    const kept = app.importLog(
      input([food('kept-1', {food_day: '2026-12-25'})]),
    );
    const keptRowIds = kept.results[0]?.row_ids ?? [];
    const out = app.importLog(
      input([
        food('kept-1', {food_day: '2026-12-25'}),
        food('new-1', {food_day: PAST_DAY}),
      ]),
    );
    expect(out.written).toBe(true);
    expect(out.added).toBe(1);
    expect(out.already_there).toBe(1);
    expect(out.problems).toBe(0);
    expect(out.food_days).toEqual([PAST_DAY]);
    expect(out.results[0]).toMatchObject({
      status: 'already_there',
      row_ids: keptRowIds,
    });
    expect(out.results[1]?.status).toBe('added');
    expect(count(main, 'log_entries')).toBe(2);
  });

  it('rolls back every table when a write fails', () => {
    const {app, main} = setupFlow();
    main.exec(`
      CREATE TRIGGER fail_learn BEFORE INSERT ON learned_names
      BEGIN
        SELECT RAISE(ABORT, 'learn write failed');
      END;
    `);
    expect(() =>
      app.importLog(
        input(
          [
            {
              client_id: 'rollback-water',
              water: {amount: 1, unit: 'glass'},
              food_day: PAST_DAY,
            },
            {
              client_id: 'rollback-word',
              words: 'dal',
              amount: 1,
              unit: 'katori',
              food_day: PAST_DAY,
              meal: 'lunch',
            },
          ],
          {learn: true},
        ),
      ),
    ).toThrow(/learn write failed/);
    expect(count(main, 'log_entries')).toBe(0);
    expect(count(main, 'water_entries')).toBe(0);
    expect(count(main, 'import_ids')).toBe(0);
    expect(count(main, 'import_rows')).toBe(0);
    expect(count(main, 'learned_names')).toBe(0);
  });
});

describe('importLog limits and bulk data', () => {
  it('records 500 entries and adds nothing on the second call', () => {
    const {app, main} = setupFlow();
    const entries = Array.from({length: 500}, (_value, index) =>
      food(`bulk-${index}`),
    );
    const parsed = input(entries);
    const first = app.importLog(parsed);
    expect(first.written).toBe(true);
    expect(first.added).toBe(500);
    expect(first.already_there).toBe(0);
    expect(first.problems).toBe(0);
    expect(first.results).toHaveLength(500);
    expect(first.results.every(result => result.status === 'added')).toBe(true);
    expect(first.results.every(result => result.row_ids.length === 1)).toBe(
      true,
    );
    expect(first.food_days).toEqual([PAST_DAY]);
    expect(count(main, 'log_entries')).toBe(500);
    expect(count(main, 'import_ids')).toBe(500);
    expect(count(main, 'import_rows')).toBe(500);
    const second = app.importLog(parsed);
    expect(second.written).toBe(false);
    expect(second.added).toBe(0);
    expect(second.already_there).toBe(500);
    expect(second.problems).toBe(0);
    expect(second.food_days).toEqual([]);
    expect(
      second.results.every(result => result.status === 'already_there'),
    ).toBe(true);
    expect(second.results.map(result => result.row_ids)).toEqual(
      first.results.map(result => result.row_ids),
    );
    expect(count(main, 'log_entries')).toBe(500);
    expect(count(main, 'import_ids')).toBe(500);
    expect(count(main, 'import_rows')).toBe(500);
  });

  it('throws invalid_input for 51 words entries before a search', () => {
    const {app, main} = setupFlow();
    failSearches(app);
    const entries = Array.from({length: 51}, (_value, index) => ({
      client_id: `words-${index}`,
      words: 'dal',
      amount: 1,
      unit: 'katori',
      food_day: PAST_DAY,
      meal: 'lunch',
    }));
    const error = crumbError(() => app.importLog(input(entries)));
    expect(error?.code).toBe('invalid_input');
    expect(error?.message).toMatch(/at most 50/);
    expect(count(main, 'log_entries')).toBe(0);
    expect(count(main, 'import_ids')).toBe(0);
  });

  it('accepts 50 words entries when the search is sure', () => {
    const {app, main} = setupFlow();
    const result = app.searchFood({
      query: 'dal',
      amount: 1,
      unit: 'katori',
      limit: 5,
    });
    const search = dependenciesOf(app).search as unknown as {
      search: (value: unknown) => typeof result;
    };
    search.search = () => result;
    const entries = Array.from({length: 50}, (_value, index) => ({
      client_id: `words-${index}`,
      words: 'dal',
      amount: 1,
      unit: 'katori',
      food_day: PAST_DAY,
      meal: 'lunch',
    }));
    const out = app.importLog(input(entries));
    expect(out.written).toBe(true);
    expect(out.added).toBe(50);
    expect(out.problems).toBe(0);
    expect(count(main, 'log_entries')).toBe(50);
  });
});

describe('importLog error edges', () => {
  it('reports a repeated known client ID after already_there', () => {
    const {app, main} = setupFlow();
    const entry = food('known-repeat');
    const first = app.importLog(input([entry]));
    const rowIds = first.results[0]?.row_ids ?? [];
    const second = app.importLog(input([entry, entry]));
    expect(second.written).toBe(false);
    expect(second.already_there).toBe(1);
    expect(second.problems).toBe(1);
    expect(second.results[0]).toMatchObject({
      status: 'already_there',
      row_ids: rowIds,
    });
    expect(second.results[1]?.status).toBe('error');
    expect(second.results[1]?.error?.message).toMatch(/repeated/);
    expect(count(main, 'log_entries')).toBe(1);
  });

  it('throws a real error from the search', () => {
    const {app, main} = setupFlow();
    const search = dependenciesOf(app).search as unknown as {
      search: (value: unknown) => unknown;
    };
    search.search = () => {
      throw new Error('search failed');
    };
    let caught: unknown = null;
    try {
      app.importLog(
        input([
          {
            client_id: 'search-error',
            words: 'dal',
            amount: 1,
            unit: 'katori',
            food_day: PAST_DAY,
            meal: 'lunch',
          },
        ]),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe('search failed');
    expect(count(main, 'log_entries')).toBe(0);
    expect(count(main, 'import_ids')).toBe(0);
  });
});
