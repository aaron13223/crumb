import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {afterEach, describe, expect, it} from 'vitest';
import {migrate} from '../core/db/migrate.ts';
import {findMissingKeys} from './missing_keys.ts';

const TEST_ROOT =
  process.env['CRUMB_TEST_TMP'] ??
  path.join(process.cwd(), '.tmp', 'missing-keys-tests');
const MIGRATIONS = path.resolve(import.meta.dirname, '../../migrations');
const tempDirs: string[] = [];

function tempDir(): string {
  fs.mkdirSync(TEST_ROOT, {recursive: true});
  const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'case-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

function makeCatalog(file: string): void {
  const db = new Database(file);
  try {
    migrate(db, 'catalog');
    const food = db.prepare(
      'INSERT INTO foods (food_key, name, blocked) VALUES (?, ?, ?)',
    );
    food.run('demo:present', 'Present Invented Food', 0);
    food.run('demo:blocked', 'Blocked Invented Food', 1);
    food.run('legacy:new', 'Renamed Invented Food', 0);
    db.prepare('INSERT INTO old_keys (old_key, food_key) VALUES (?, ?)').run(
      'demo:old',
      'demo:present',
    );
  } finally {
    db.close();
  }
}

function makeMain(file: string, version: 1 | 2): Database.Database {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.exec(
    fs.readFileSync(path.join(MIGRATIONS, 'main', '001_init.sql'), 'utf8'),
  );
  db.pragma('user_version = 1');
  if (version === 2) {
    db.exec(
      fs.readFileSync(
        path.join(MIGRATIONS, 'main', '002_replaces.sql'),
        'utf8',
      ),
    );
    db.pragma('user_version = 2');
  }
  return db;
}

function insertLearned(
  db: Database.Database,
  words: string,
  foodKey: string,
): void {
  db.prepare(
    `INSERT INTO learned_names (words, food_key, updated_at)
     VALUES (?, ?, '2026-12-27T00:00:00.000Z')`,
  ).run(words, foodKey);
}

function insertRecipe(
  db: Database.Database,
  id: string,
  name: string,
  deleted: boolean,
): void {
  db.prepare(
    `INSERT INTO recipes (id, name, created_at, updated_at, deleted_at)
     VALUES (?, ?, '2026-12-27T00:00:00.000Z',
       '2026-12-27T00:00:00.000Z', ?)`,
  ).run(id, name, deleted ? '2026-12-27T01:00:00.000Z' : null);
}

function insertMeal(
  db: Database.Database,
  id: string,
  name: string,
  deleted: boolean,
): void {
  db.prepare(
    `INSERT INTO saved_meals (id, name, created_at, updated_at, deleted_at)
     VALUES (?, ?, '2026-12-27T00:00:00.000Z',
       '2026-12-27T00:00:00.000Z', ?)`,
  ).run(id, name, deleted ? '2026-12-27T01:00:00.000Z' : null);
}

function insertLine(
  db: Database.Database,
  id: string,
  owner: {readonly recipeId: string} | {readonly mealId: string},
  position: number,
  foodKey: string | null,
): void {
  const recipeId = 'recipeId' in owner ? owner.recipeId : null;
  const mealId = 'mealId' in owner ? owner.mealId : null;
  db.prepare(
    `INSERT INTO ingredient_lines (id, recipe_id, meal_id, position,
       food_key, name, nutrients_json)
     VALUES (?, ?, ?, ?, ?, 'Invented ingredient', '{}')`,
  ).run(id, recipeId, mealId, position, foodKey);
}

function insertOwn(
  db: Database.Database,
  options: {
    readonly id: string;
    readonly name: string;
    readonly deleted: boolean;
    readonly replaces?: string;
  },
): void {
  const deletedAt = options.deleted ? '2026-12-27T01:00:00.000Z' : null;
  if (options.replaces === undefined) {
    db.prepare(
      `INSERT INTO own_foods (id, name, basis, nutrients_json,
         created_at, updated_at, deleted_at)
       VALUES (?, ?, 'per_100g', '{}', '2026-12-27T00:00:00.000Z',
         '2026-12-27T00:00:00.000Z', ?)`,
    ).run(options.id, options.name, deletedAt);
    return;
  }
  db.prepare(
    `INSERT INTO own_foods (id, name, basis, nutrients_json, replaces,
       created_at, updated_at, deleted_at)
     VALUES (?, ?, 'per_100g', '{}', ?, '2026-12-27T00:00:00.000Z',
       '2026-12-27T00:00:00.000Z', ?)`,
  ).run(options.id, options.name, options.replaces, deletedAt);
}

describe('findMissingKeys', () => {
  it('returns null when main.db does not exist', () => {
    const dir = tempDir();
    const catalog = path.join(dir, 'catalog.db');
    makeCatalog(catalog);
    expect(
      findMissingKeys({mainDb: path.join(dir, 'main.db'), catalog}),
    ).toBeNull();
  });

  it('reads a version 1 main.db in WAL mode and leaves it unchanged', () => {
    const dir = tempDir();
    const catalog = path.join(dir, 'catalog.db');
    const mainDb = path.join(dir, 'main.db');
    makeCatalog(catalog);
    const db = makeMain(mainDb, 1);
    try {
      insertLearned(db, 'z words', 'hme:gone');
      insertLearned(db, 'a words', 'hme:gone');
      insertLearned(db, 'indb words', 'indb:gone');
      insertLearned(db, 'present words', 'demo:present');
      insertLearned(db, 'blocked words', 'demo:blocked');
      insertLearned(db, 'old words', 'demo:old');
      insertLearned(db, 'own words', 'own:testfood01');
      insertLearned(db, 'recipe words', 'recipe:testrecipe01');

      insertRecipe(db, 'recipe:active1', 'Zeta Recipe', false);
      insertRecipe(db, 'recipe:active2', 'Alpha Recipe', false);
      insertRecipe(db, 'recipe:deleted1', 'Deleted Recipe', true);
      insertLine(db, 'line:r1', {recipeId: 'recipe:active1'}, 0, 'usda:gone');
      insertLine(db, 'line:r2', {recipeId: 'recipe:active1'}, 1, 'usda:gone');
      insertLine(
        db,
        'line:r3',
        {recipeId: 'recipe:active1'},
        2,
        'hme:recipegone',
      );
      insertLine(
        db,
        'line:r4',
        {recipeId: 'recipe:active2'},
        0,
        'hme:recipegone',
      );
      insertLine(
        db,
        'line:r5',
        {recipeId: 'recipe:active1'},
        3,
        'demo:present',
      );
      insertLine(
        db,
        'line:r6',
        {recipeId: 'recipe:active1'},
        4,
        'demo:blocked',
      );
      insertLine(db, 'line:r7', {recipeId: 'recipe:active1'}, 5, 'demo:old');
      insertLine(db, 'line:r8', {recipeId: 'recipe:active1'}, 6, null);
      insertLine(
        db,
        'line:r9',
        {recipeId: 'recipe:deleted1'},
        0,
        'indb:deletedrecipe',
      );

      insertMeal(db, 'meal:active1', 'Zeta Meal', false);
      insertMeal(db, 'meal:active2', 'Alpha Meal', false);
      insertMeal(db, 'meal:deleted1', 'Deleted Meal', true);
      insertLine(db, 'line:m1', {mealId: 'meal:active1'}, 0, 'indb:mealgone');
      insertLine(db, 'line:m2', {mealId: 'meal:active1'}, 1, 'indb:mealgone');
      insertLine(db, 'line:m3', {mealId: 'meal:active2'}, 0, 'hme:mealgone');
      insertLine(db, 'line:m4', {mealId: 'meal:active1'}, 2, 'demo:present');
      insertLine(
        db,
        'line:m5',
        {mealId: 'meal:deleted1'},
        0,
        'hme:deletedmeal',
      );
      insertOwn(db, {id: 'own:live1', name: 'Live Own Food', deleted: false});
      insertOwn(db, {
        id: 'own:deleted1',
        name: 'Deleted Own Food',
        deleted: true,
      });

      const report = findMissingKeys({mainDb, catalog});
      expect(report).toEqual({
        learned_names: [
          {food_key: 'hme:gone', used_by: 'a words'},
          {food_key: 'hme:gone', used_by: 'z words'},
          {food_key: 'indb:gone', used_by: 'indb words'},
        ],
        recipe_lines: [
          {food_key: 'hme:recipegone', used_by: 'Alpha Recipe'},
          {food_key: 'hme:recipegone', used_by: 'Zeta Recipe'},
          {food_key: 'usda:gone', used_by: 'Zeta Recipe'},
        ],
        saved_meal_lines: [
          {food_key: 'hme:mealgone', used_by: 'Alpha Meal'},
          {food_key: 'indb:mealgone', used_by: 'Zeta Meal'},
        ],
        replaces: [],
      });
      expect(db.pragma('user_version', {simple: true})).toBe(1);
      const columns = db
        .prepare('PRAGMA table_info(own_foods)')
        .all() as Array<{readonly name: string}>;
      expect(columns.map(column => column.name)).not.toContain('replaces');
    } finally {
      db.close();
    }
  });

  it('reports live replaces from a version 2 main.db in sorted order', () => {
    const dir = tempDir();
    const catalog = path.join(dir, 'catalog.db');
    const mainDb = path.join(dir, 'main.db');
    makeCatalog(catalog);
    const db = makeMain(mainDb, 2);
    try {
      insertOwn(db, {
        id: 'own:corr1',
        name: 'Zeta Correction',
        deleted: false,
        replaces: 'hme:replaced',
      });
      insertOwn(db, {
        id: 'own:corr2',
        name: 'Alpha Correction',
        deleted: false,
        replaces: 'demo:present',
      });
      insertOwn(db, {
        id: 'own:corr3',
        name: 'Old Key Correction',
        deleted: false,
        replaces: 'demo:old',
      });
      insertOwn(db, {
        id: 'own:corr4',
        name: 'Blocked Correction',
        deleted: false,
        replaces: 'demo:blocked',
      });
      insertOwn(db, {
        id: 'own:corr5',
        name: 'Missing Replacement',
        deleted: false,
        replaces: 'usda:replaced',
      });
      insertOwn(db, {
        id: 'own:corr6',
        name: 'Private Key Correction',
        deleted: false,
        replaces: 'own:testfood01',
      });
      insertOwn(db, {
        id: 'own:deleted1',
        name: 'Deleted Correction',
        deleted: true,
        replaces: 'hme:deletedreplace',
      });

      expect(findMissingKeys({mainDb, catalog})).toEqual({
        learned_names: [],
        recipe_lines: [],
        saved_meal_lines: [],
        replaces: [
          {food_key: 'hme:replaced', used_by: 'Zeta Correction'},
          {food_key: 'usda:replaced', used_by: 'Missing Replacement'},
        ],
      });
      expect(db.pragma('user_version', {simple: true})).toBe(2);
    } finally {
      db.close();
    }
  });
});
