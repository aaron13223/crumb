/** @fileoverview Tests for database migrations, catalog indexes and ids. */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import {
  FIXTURE_FOODS,
  fixtureCatalog,
} from '../../../tests/fixtures/catalog.ts';
import {memoryRestaurants} from '../../../tests/fixtures/core.ts';
import {database090} from '../../../tests/fixtures/database_0_9_0.ts';
import {foodKeySchema} from '../../schemas/common.ts';
import {newId} from './ids.ts';
import {migrate, newestVersion} from './migrate.ts';

const MIGRATIONS = path.resolve(import.meta.dirname, '../../../migrations');

describe('migrate', () => {
  it.each([
    ['main', 9],
    ['restaurants', 1],
    ['catalog', 2],
  ] as const)('creates %s once', (name, files) => {
    const db = new Database(':memory:');
    expect(migrate(db, name)).toBe(files);
    expect(migrate(db, name)).toBe(0);
  });

  it('gives the newest version of each database', () => {
    expect(newestVersion('main')).toBe(9);
    expect(newestVersion('restaurants')).toBe(1);
    expect(newestVersion('catalog')).toBe(2);
  });

  it('migrates a version 2 log entry and keeps the new columns null', () => {
    const db = new Database(':memory:');
    try {
      const dir = path.join(MIGRATIONS, 'main');
      db.exec(fs.readFileSync(path.join(dir, '001_init.sql'), 'utf8'));
      db.pragma('user_version = 1');
      db.exec(fs.readFileSync(path.join(dir, '002_replaces.sql'), 'utf8'));
      db.pragma('user_version = 2');
      const now = '2026-12-27T08:00:00.000Z';
      db.prepare(
        `INSERT INTO log_entries
           (id, food_day, eaten_at, meal, name, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'entry:old0000001',
        '2026-12-26',
        '2026-12-27T01:30:00+05:30',
        'dinner',
        'Old Dal',
        'manual',
        now,
        now,
      );
      expect(migrate(db, 'main')).toBe(7);
      expect(db.pragma('user_version', {simple: true})).toBe(9);
      const row = db
        .prepare('SELECT * FROM log_entries WHERE id = ?')
        .get('entry:old0000001') as Record<string, unknown>;
      expect(row).toMatchObject({
        id: 'entry:old0000001',
        food_day: '2026-12-26',
        eaten_at: '2026-12-27T01:30:00+05:30',
        meal: 'dinner',
        name: 'Old Dal',
        source: 'manual',
        logged_from: null,
        log_group: null,
      });
    } finally {
      db.close();
    }
  });

  it('migrates a version 3 database and keeps an old entry unchanged', () => {
    const db = new Database(':memory:');
    try {
      const dir = path.join(MIGRATIONS, 'main');
      db.exec(fs.readFileSync(path.join(dir, '001_init.sql'), 'utf8'));
      db.pragma('user_version = 1');
      db.exec(fs.readFileSync(path.join(dir, '002_replaces.sql'), 'utf8'));
      db.pragma('user_version = 2');
      db.exec(fs.readFileSync(path.join(dir, '003_time.sql'), 'utf8'));
      db.pragma('user_version = 3');
      const now = '2026-12-27T08:00:00.000Z';
      db.prepare(
        `INSERT INTO log_entries
           (id, food_day, eaten_at, meal, name, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'entry:old0000002',
        '2026-12-26',
        '2026-12-27T01:30:00+05:30',
        'dinner',
        'Old Roti',
        'manual',
        now,
        now,
      );
      const before = db
        .prepare('SELECT * FROM log_entries WHERE id = ?')
        .get('entry:old0000002');
      expect(migrate(db, 'main')).toBe(6);
      expect(db.pragma('user_version', {simple: true})).toBe(9);
      const after = db
        .prepare('SELECT * FROM log_entries WHERE id = ?')
        .get('entry:old0000002');
      expect(after).toEqual({
        ...(before as object),
        partial_json: '[]',
        version: 1,
        time_assumed: 0,
        made_by_key: null,
        made_by_item: null,
      });
    } finally {
      db.close();
    }
  });

  it('migrates version 5 goals to the new table and keeps all rows', () => {
    const db = new Database(':memory:');
    try {
      db.pragma('foreign_keys = ON');
      const dir = path.join(MIGRATIONS, 'main');
      const old = fs.readdirSync(dir).sort().slice(0, 5);
      for (const file of old) {
        db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
      }
      db.pragma('user_version = 5');
      const insert = db.prepare(
        'INSERT INTO goals (metric, start_date, kind, amount) VALUES (?, ?, ?, ?)',
      );
      insert.run('kcal', '2026-12-01', 'target', 2000.5);
      insert.run('kcal', '2026-12-20', 'target', null);
      insert.run('protein_g', '2026-12-01', 'minimum', 0);
      insert.run('sodium_mg', '2027-01-05', 'maximum', 2300);
      insert.run('water_ml', '2026-12-01', 'minimum', null);
      const select = db.prepare(
        'SELECT metric, start_date, kind, amount FROM goals ORDER BY metric, start_date',
      );
      const before = select.all();

      expect(migrate(db, 'main')).toBe(4);
      expect(db.pragma('user_version', {simple: true})).toBe(9);
      expect(select.all()).toEqual(before);
      expect(
        db.prepare('SELECT COUNT(amount_max) AS n FROM goals').get(),
      ).toEqual({n: 0});
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE name = 'goals_new'")
          .all(),
      ).toEqual([]);
      expect(() => insert.run('kcal', '2026-12-01', 'target', 1)).toThrow(
        /UNIQUE/,
      );
    } finally {
      db.close();
    }
  });

  it('checks goal ranges, the new metrics and day statuses', () => {
    const db = new Database(':memory:');
    try {
      migrate(db, 'main');
      const goal = db.prepare(
        'INSERT INTO goals (metric, start_date, kind, amount, amount_max) VALUES (?, ?, ?, ?, ?)',
      );
      goal.run('saturated_fat_g', '2026-12-01', 'maximum', 20, null);
      goal.run('potassium_mg', '2026-12-01', 'range', 3000, 4000);
      goal.run('potassium_mg', '2026-12-20', 'range', null, null);
      for (const [kind, amount, max] of [
        ['range', 100, null],
        ['range', 100, 100],
        ['range', null, 100],
        ['target', 100, 200],
      ] as const) {
        expect(() => goal.run('kcal', '2026-12-01', kind, amount, max)).toThrow(
          /CHECK/,
        );
      }
      const day = db.prepare(
        'INSERT INTO day_status (food_day, status, updated_at) VALUES (?, ?, ?)',
      );
      const now = '2026-12-27T08:00:00.000Z';
      day.run('2026-12-26', 'fast', now);
      expect(() => day.run('2026-12-25', 'skipped', now)).toThrow(/CHECK/);
      expect(() => day.run('yesterday', 'fast', now)).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });

  it('keeps one settings row and checks the day start', () => {
    const db = new Database(':memory:');
    try {
      migrate(db, 'main');
      const insert = db.prepare(
        'INSERT INTO settings (id, meal_times_json, day_start, updated_at) VALUES (?, ?, ?, ?)',
      );
      expect(() =>
        insert.run(2, '[]', '00:00', '2026-12-27T08:00:00.000Z'),
      ).toThrow(/CHECK/);
      expect(() =>
        insert.run(1, '[]', 'not-time', '2026-12-27T08:00:00.000Z'),
      ).toThrow(/CHECK/);
      insert.run(1, '[]', '23:59', '2026-12-27T08:00:00.000Z');
      expect(() =>
        insert.run(1, '[]', '00:00', '2026-12-27T08:00:00.000Z'),
      ).toThrow(/UNIQUE/);
    } finally {
      db.close();
    }
  });

  it('checks import IDs and their rows', () => {
    const db = new Database(':memory:');
    try {
      migrate(db, 'main');
      db.pragma('foreign_keys = ON');
      const addId = db.prepare(
        'INSERT INTO import_ids (client_id, entry_hash, created_at) VALUES (?, ?, ?)',
      );
      expect(() => addId.run('', 'hash', '2026-12-27T08:00:00.000Z')).toThrow(
        /CHECK/,
      );
      addId.run('client-1', 'hash', '2026-12-27T08:00:00.000Z');
      const addRow = db.prepare(
        'INSERT INTO import_rows (client_id, row_id, position) VALUES (?, ?, ?)',
      );
      expect(() => addRow.run('client-1', 'own:testfood01', 0)).toThrow(
        /CHECK/,
      );
      expect(() => addRow.run('missing', 'entry:abc', 0)).toThrow(
        /FOREIGN KEY/,
      );
      addRow.run('client-1', 'entry:abc', 0);
      expect(() => addRow.run('client-1', 'water:def', 0)).toThrow(/UNIQUE/);
    } finally {
      db.close();
    }
  });

  it('marks old entries of a recipe with unknown kcal as partial', () => {
    const db = new Database(':memory:');
    try {
      const dir = path.join(MIGRATIONS, 'main');
      for (const file of fs.readdirSync(dir).sort().slice(0, 6)) {
        db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
      }
      db.pragma('user_version = 6');
      const insert = db.prepare(
        `INSERT INTO log_entries
           (id, food_day, meal, name, kcal, flags_json, source, created_at, updated_at)
         VALUES (?, '2026-12-26', 'lunch', 'Old Curry', ?, ?, 'recipe', '', '')`,
      );
      insert.run('entry:a', 300, '["incomplete_nutrition"]');
      insert.run('entry:b', 300, '["incomplete_nutrition","stated"]');
      insert.run('entry:c', null, '["incomplete_nutrition"]');
      insert.run('entry:d', 300, '[]');
      expect(migrate(db, 'main')).toBe(3);
      expect(
        db
          .prepare('SELECT kcal, partial_json FROM log_entries ORDER BY id')
          .raw()
          .all(),
      ).toEqual([
        [300, '["kcal"]'],
        [300, '[]'],
        [null, '[]'],
        [300, '[]'],
      ]);
    } finally {
      db.close();
    }
  });

  it('marks old lines and entries of a recipe inside a recipe or a meal', () => {
    const db = new Database(':memory:');
    try {
      const dir = path.join(MIGRATIONS, 'main');
      for (const file of fs.readdirSync(dir).sort().slice(0, 6)) {
        db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
      }
      db.pragma('user_version = 6');
      const recipe = db.prepare(
        `INSERT INTO recipes (id, name, created_at, updated_at)
         VALUES (?, 'Old Curry', '', '')`,
      );
      for (const id of ['inner', 'outer', 'top', 'full']) {
        recipe.run(`recipe:${id}`);
      }
      db.exec(
        `INSERT INTO saved_meals (id, name, created_at, updated_at)
         VALUES ('meal:set', 'Old Set', '', '')`,
      );
      const line = db.prepare(
        `INSERT INTO ingredient_lines
           (id, recipe_id, meal_id, position, food_key, name, nutrients_json)
         VALUES (?, ?, ?, 0, ?, 'Line', ?)`,
      );
      const known = JSON.stringify({
        ...{kcal: 300, protein_g: 5, carbs_g: 5, fat_g: 5},
        ...{fibre_g: 5, sugar_g: 5, sodium_mg: 5, micros: {}},
      });
      const noKcal = known.replace('300', 'null');
      line.run('line:a', 'recipe:inner', null, null, noKcal);
      line.run('line:b', 'recipe:outer', null, 'recipe:inner', known);
      line.run('line:c', 'recipe:top', null, 'recipe:outer', known);
      line.run('line:d', null, 'meal:set', 'recipe:inner', known);
      line.run('line:e', 'recipe:full', null, 'demo:1', known);
      line.run('line:f', null, 'meal:set', 'recipe:full', known);
      const entry = db.prepare(
        `INSERT INTO log_entries
           (id, food_day, meal, name, kcal, food_key, source, flags_json,
            created_at, updated_at)
         VALUES (?, '2026-12-26', 'lunch', 'Old', 300, ?, ?, ?, '', '')`,
      );
      entry.run('entry:a', 'recipe:top', 'recipe', '[]');
      entry.run('entry:b', 'recipe:inner', 'meal', '[]');
      // The recipe was complete when the user logged it.
      entry.run('entry:c', 'recipe:inner', 'recipe', '[]');
      entry.run('entry:d', 'recipe:top', 'recipe', '["stated"]');
      entry.run('entry:e', 'recipe:full', 'meal', '[]');

      expect(migrate(db, 'main')).toBe(3);
      const lines = db
        .prepare('SELECT nutrients_json FROM ingredient_lines ORDER BY id')
        .pluck()
        .all() as string[];
      const marked = {...JSON.parse(known), partial: ['kcal']};
      expect(lines.map(text => JSON.parse(text))).toEqual([
        JSON.parse(noKcal),
        marked,
        marked,
        marked,
        JSON.parse(known),
        JSON.parse(known),
      ]);
      expect(
        db
          .prepare('SELECT partial_json FROM log_entries ORDER BY id')
          .pluck()
          .all(),
      ).toEqual(['["kcal"]', '["kcal"]', '[]', '[]', '[]']);
      // Many recipes have no import key.
      expect(
        db.prepare('SELECT count(import_key) FROM recipes').pluck().get(),
      ).toBe(0);
    } finally {
      db.close();
    }
  });

  it('migrates a version 4 database and keeps an old entry unchanged', () => {
    const db = new Database(':memory:');
    try {
      const dir = path.join(MIGRATIONS, 'main');
      db.exec(fs.readFileSync(path.join(dir, '001_init.sql'), 'utf8'));
      db.pragma('user_version = 1');
      db.exec(fs.readFileSync(path.join(dir, '002_replaces.sql'), 'utf8'));
      db.pragma('user_version = 2');
      db.exec(fs.readFileSync(path.join(dir, '003_time.sql'), 'utf8'));
      db.pragma('user_version = 3');
      db.exec(fs.readFileSync(path.join(dir, '004_import.sql'), 'utf8'));
      db.pragma('user_version = 4');
      const now = '2026-12-27T08:00:00.000Z';
      db.prepare(
        `INSERT INTO log_entries
           (id, food_day, eaten_at, meal, name, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'entry:old0000003',
        '2026-12-26',
        '2026-12-27T01:30:00+05:30',
        'dinner',
        'Old Rice',
        'manual',
        now,
        now,
      );
      const before = db
        .prepare('SELECT * FROM log_entries WHERE id = ?')
        .get('entry:old0000003');
      expect(migrate(db, 'main')).toBe(5);
      expect(db.pragma('user_version', {simple: true})).toBe(9);
      const after = db
        .prepare('SELECT * FROM log_entries WHERE id = ?')
        .get('entry:old0000003');
      expect(after).toEqual({
        ...(before as object),
        partial_json: '[]',
        version: 1,
        time_assumed: 0,
        made_by_key: null,
        made_by_item: null,
      });
    } finally {
      db.close();
    }
  });

  it('fills stored answers with empty lists, null items and odd text', () => {
    const db = database090({});
    try {
      const text = 'a "quote", a \\ and \n\u0001 दाल 🍲';
      const numbers = [0.30000000000000004, 1e-7, 1e21, 123456789.123456];
      const day = {food_day: '2026-12-26', total: numbers};
      const answers = {
        empty: {entries: [], water: [], notes: [text], day},
        noDay: {logged: true, entries: [], assumed: [], day: null},
        gone: {
          entry: {id: 'entry:gone', exact_words: text, amount: 1e-7},
          water: null,
          days: [],
        },
        nothing: {entry: null, water: null, days: [day, day]},
      };
      const insert = db.prepare(
        `INSERT INTO repeat_keys (key, request_hash, answer_json, created_at)
         VALUES (?, 'hash', ?, '2026-12-27T08:00:00.000Z')`,
      );
      for (const [key, answer] of Object.entries(answers)) {
        insert.run(key, JSON.stringify(answer));
      }
      migrate(db, 'main');
      const stored = (key: string): unknown =>
        JSON.parse(
          db
            .prepare('SELECT answer_json FROM repeat_keys WHERE key = ?')
            .pluck()
            .get(key) as string,
        );
      const filled = {...day, status: null, status_version: 0};
      expect(stored('empty')).toEqual({...answers.empty, day: filled});
      expect(stored('noDay')).toEqual({
        ...answers.noDay,
        days: [],
        item_assumed: [],
      });
      // An entry that is gone has no group.
      expect(stored('gone')).toEqual({
        ...answers.gone,
        entry: {
          ...answers.gone.entry,
          images: [],
          version: 1,
          time_assumed: false,
          logged_from: null,
          log_group: null,
          made_by: null,
        },
      });
      expect(stored('nothing')).toEqual({
        ...answers.nothing,
        days: [filled, filled],
      });
    } finally {
      db.close();
    }
  });

  it('checks the new columns and tables of version 8', () => {
    const db = new Database(':memory:');
    try {
      migrate(db, 'main');
      db.pragma('foreign_keys = ON');
      const now = '2026-12-27T08:00:00.000Z';
      const day = db.prepare(
        'INSERT INTO day_status (food_day, status, updated_at) VALUES (?, ?, ?)',
      );
      day.run('2026-12-26', null, now);
      expect(() => day.run('2026-12-25', 'skipped', now)).toThrow(/CHECK/);
      expect(db.prepare('SELECT version FROM day_status').pluck().get()).toBe(
        1,
      );
      const version = db.prepare(
        `INSERT INTO entry_versions (entry_id, version, row_json, created_at)
         VALUES (?, 1, '{}', ?)`,
      );
      expect(() => version.run('own:testfood01', now)).toThrow(/CHECK/);
      version.run('water:abc', now);
      expect(() => version.run('water:abc', now)).toThrow(/UNIQUE/);
      const image = db.prepare(
        `INSERT INTO entry_version_images (entry_id, version, image_id, position)
         VALUES (?, 1, 'image:gone', 0)`,
      );
      expect(() => image.run('entry:none')).toThrow(/FOREIGN KEY/);
      // An old version can name an image that is gone.
      image.run('water:abc');
      expect(() =>
        db
          .prepare(
            `INSERT INTO repeat_keys
               (key, call, request_hash, answer_json, created_at)
             VALUES ('k', '', 'hash', '{}', ?)`,
          )
          .run(now),
      ).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });

  it('adds made_by and estimate to the stored answers of version 8', () => {
    const db = new Database(':memory:');
    try {
      const dir = path.join(MIGRATIONS, 'main');
      for (const file of fs.readdirSync(dir).sort().slice(0, 8)) {
        db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
      }
      db.pragma('user_version = 8');
      // Only the fields that the migration reads or must keep.
      const text = 'a "quote", a \\ and \n\u0001 दाल 🍲';
      const entry = {id: 'entry:gone', eaten_at: null, amount: 1e-7, text};
      const water = {id: 'water:gone', eaten_at: null, ml: 333.3};
      const line = {id: 'line:a', food_key: null, grams: null};
      const day = {food_day: '2026-12-26', water_ml: null, status: null};
      const recipe = {id: 'recipe:a', servings: null, ingredients: [line]};
      const answers = [
        ['log_food', {logged: true, entries: [entry, {}], day: null}],
        ['log_food', {logged: true, entries: [], day}],
        ['log_water', {entry: water, day}],
        ['update_entry', {entry: null, water, days: [day]}],
        ['update_entry', {entry, water: null, days: []}],
        ['copy_entries', {entries: [], water: [water, water], day}],
        ['copy_entries', {entries: [entry], water: [], day}],
        ['save_recipe', {recipe, already_there: true, changes: []}],
        ['save_meal', {id: 'meal:a', notes: null, items: [line, line]}],
        ['set_day', day],
        ['save_food', {id: 'own:a', estimate: true}],
      ] as const;
      const insert = db.prepare(
        `INSERT INTO repeat_keys (key, call, request_hash, answer_json, created_at)
         VALUES (?, ?, 'hash', ?, '2026-12-27T08:00:00.000Z')`,
      );
      answers.forEach(([call, answer], index) => {
        insert.run(`key-${index}`, call, JSON.stringify(answer));
      });
      migrate(db, 'main');

      const made = {made_by: null};
      const marked = {estimate: false};
      const entryMade = {...entry, ...made};
      const waterMade = {...water, ...made};
      const lineMarked = {...line, ...marked};
      const expected = [
        {logged: true, entries: [entryMade, made], day: null},
        {logged: true, entries: [], day},
        {entry: waterMade, day},
        {entry: null, water: waterMade, days: [day]},
        {entry: entryMade, water: null, days: []},
        {entries: [], water: [waterMade, waterMade], day},
        {entries: [entryMade], water: [], day},
        {
          recipe: {...recipe, ingredients: [lineMarked]},
          already_there: true,
          changes: [],
        },
        {id: 'meal:a', notes: null, items: [lineMarked, lineMarked]},
        day,
        {id: 'own:a', estimate: true},
      ];
      expected.forEach((answer, index) => {
        const stored = db
          .prepare('SELECT answer_json FROM repeat_keys WHERE key = ?')
          .pluck()
          .get(`key-${index}`) as string;
        expect(JSON.parse(stored), `key-${index}`).toStrictEqual(answer);
      });
    } finally {
      db.close();
    }
  });

  it('checks the new columns of version 9', () => {
    const db = new Database(':memory:');
    try {
      migrate(db, 'main');
      const water = db.prepare(
        `INSERT INTO water_entries
           (id, food_day, ml, created_at, updated_at, made_by_key, made_by_item)
         VALUES (?, '2026-12-26', 250, '', '', ?, ?)`,
      );
      water.run('water:a', null, null);
      water.run('water:b', 'key', null);
      water.run('water:c', 'key', 0);
      expect(() => water.run('water:d', null, 0)).toThrow(/CHECK/);
      const line = db.prepare(
        `INSERT INTO ingredient_lines
           (id, meal_id, position, name, nutrients_json, estimate)
         VALUES (?, 'meal:a', 0, 'Line', '{}', ?)`,
      );
      db.pragma('foreign_keys = OFF');
      line.run('line:a', 1);
      expect(() => line.run('line:b', 2)).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });

  it('checks image rows and links', () => {
    const db = new Database(':memory:');
    try {
      migrate(db, 'main');
      db.pragma('foreign_keys = ON');
      const addImage = db.prepare(
        `INSERT INTO images
           (id, width, height, bytes, caption, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      );
      expect(() =>
        addImage.run('own:abc', 1, 1, 1, null, 'now', 'now'),
      ).toThrow(/CHECK/);
      expect(() =>
        addImage.run('image:abc', 0, 1, 1, null, 'now', 'now'),
      ).toThrow(/CHECK/);
      expect(() =>
        addImage.run('image:abc', 1, 0, 1, null, 'now', 'now'),
      ).toThrow(/CHECK/);
      expect(() =>
        addImage.run('image:abc', 1, 1, 0, null, 'now', 'now'),
      ).toThrow(/CHECK/);
      addImage.run('image:one0000001', 10, 20, 30, 'Test', 'now', 'now');
      const addLink = db.prepare(
        'INSERT INTO image_links (target_id, image_id, position) VALUES (?, ?, ?)',
      );
      expect(() => addLink.run('water:abc', 'image:one0000001', 0)).toThrow(
        /CHECK/,
      );
      expect(() => addLink.run('entry:abc', 'image:missing001', 0)).toThrow(
        /FOREIGN KEY/,
      );
      expect(() => addLink.run('entry:abc', 'image:one0000001', -1)).toThrow(
        /CHECK/,
      );
      addLink.run('entry:abc', 'image:one0000001', 0);
      expect(() => addLink.run('entry:abc', 'image:one0000001', 1)).toThrow(
        /UNIQUE|PRIMARY KEY/,
      );
    } finally {
      db.close();
    }
  });

  it('refuses a database from a newer version', () => {
    const db = new Database(':memory:');
    db.pragma('user_version = 99');
    expect(() => migrate(db, 'main')).toThrow(/version 99/);
  });

  it('rejects a bad slug and a missing source in restaurants', () => {
    const db = memoryRestaurants();
    const addRestaurant = db.prepare(
      'INSERT INTO restaurants (slug, name) VALUES (?, ?)',
    );
    expect(() => addRestaurant.run('Bad Slug', 'x')).toThrow(/CHECK/);
    const restaurantId = Number(
      addRestaurant.run('ok-slug', 'x').lastInsertRowid,
    );
    const itemId = Number(
      db
        .prepare(
          'INSERT INTO menu_items (restaurant_id, slug, name) VALUES (?, ?, ?)',
        )
        .run(restaurantId, 'item', 'Item').lastInsertRowid,
    );
    const addSize = db.prepare(
      `INSERT INTO menu_sizes (item_id, slug, label, source_id)
       VALUES (?, ?, ?, ?)`,
    );
    expect(() => addSize.run(itemId, 'regular', 'Regular', null)).toThrow(
      /NOT NULL/,
    );
    expect(() => addSize.run(itemId, 'regular', 'Regular', 999)).toThrow(
      /FOREIGN KEY/,
    );
  });
});

describe('catalog', () => {
  it('indexes names, but not those of blocked foods', () => {
    const db = fixtureCatalog().current();
    const count = (word: string) =>
      db
        ?.prepare('SELECT count(*) FROM name_words WHERE name_words MATCH ?')
        .pluck()
        .get(word);
    expect(count('dahi')).toBe(1);
    expect(count('impossible')).toBe(0);
    expect(FIXTURE_FOODS.length).toBe(50);
  });
});

describe('newId', () => {
  it('makes valid food keys', () => {
    expect(foodKeySchema.parse(newId('own'))).toMatch(/^own:[a-z0-9]{10}$/);
    expect(newId('entry')).not.toBe(newId('entry'));
  });
});
