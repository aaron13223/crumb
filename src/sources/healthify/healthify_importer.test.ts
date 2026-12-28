/** @fileoverview Tests for the Healthify database importer. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {afterEach, describe, expect, it} from 'vitest';
import type {CatalogFood} from '../../core/contracts/catalog.ts';
import type {Corrections} from './corrections.ts';
import {HealthifyImporter} from './healthify_importer.ts';

const TEST_ROOT = path.join(os.tmpdir(), 'crumb-test-tmp');
const tempDirs: string[] = [];

interface SourceFood {
  readonly id: number;
  readonly rank?: number | string | null;
  readonly kcal?: number | string | null;
  readonly protein?: number | string | null;
  readonly fats?: number | string | null;
  readonly carbs?: number | string | null;
  readonly fibre?: number | string | null;
}

interface SourceName {
  readonly foodId: number;
  readonly name: string;
  readonly canonical?: string;
}

interface SourceWeight {
  readonly foodId: number;
  readonly unit: string;
  readonly grams: number;
  readonly rank?: number;
}

function makeSource(
  foods: readonly SourceFood[],
  names: readonly SourceName[],
  weights: readonly SourceWeight[] = [],
): string {
  fs.mkdirSync(TEST_ROOT, {recursive: true});
  const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'healthify-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'healthify.sqlite');
  const db = new Database(file);
  db.exec(`
    CREATE TABLE foods (
      _id INTEGER PRIMARY KEY,
      food_rank INTEGER,
      calories,
      protein,
      fats,
      carbs,
      fibre
    );
    CREATE TABLE foodnames_v2 (
      _id INTEGER PRIMARY KEY,
      food_id INTEGER,
      food_name TEXT NOT NULL,
      canonical_food_name TEXT NOT NULL
    );
    CREATE TABLE foodmeasuretoweightmaps (
      _id INTEGER PRIMARY KEY,
      food_id INTEGER,
      measure_name TEXT NOT NULL,
      measure_weight REAL NOT NULL,
      measure_volume REAL NOT NULL,
      measure_rank INTEGER NOT NULL
    );
  `);
  const insertFood = db.prepare(
    'INSERT INTO foods VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  for (const food of foods) {
    insertFood.run(
      food.id,
      food.rank ?? 4,
      food.kcal ?? '',
      food.protein ?? '',
      food.fats ?? '',
      food.carbs ?? '',
      food.fibre ?? '',
    );
  }
  const insertName = db.prepare(
    'INSERT INTO foodnames_v2 (food_id, food_name, canonical_food_name) VALUES (?, ?, ?)',
  );
  for (const name of names) {
    insertName.run(name.foodId, name.name, name.canonical ?? name.name);
  }
  const insertWeight = db.prepare(
    `INSERT INTO foodmeasuretoweightmaps
       (food_id, measure_name, measure_weight, measure_volume, measure_rank)
     VALUES (?, ?, ?, -1, ?)`,
  );
  for (const weight of weights) {
    insertWeight.run(
      weight.foodId,
      weight.unit,
      weight.grams,
      weight.rank ?? 1,
    );
  }
  db.close();
  return file;
}

function collect(importer: HealthifyImporter): CatalogFood[] {
  return [...importer.foods()];
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('HealthifyImporter', () => {
  it('turns empty text into null and keeps numbers and ranks', () => {
    const file = makeSource(
      [
        {id: 900001, rank: 4},
        {
          id: 900002,
          rank: '',
          kcal: 100,
          protein: 10,
          fats: 5,
          carbs: 20,
          fibre: 5,
        },
      ],
      [
        {foodId: 900001, name: 'Test Dish One'},
        {foodId: 900002, name: 'Test Dish Two'},
      ],
    );
    const importer = new HealthifyImporter({
      file,
      corrections: {},
      knownZero: [],
      dryStaples: [],
    });
    const foods = collect(importer);
    expect(foods.map(food => food.food_key)).toEqual([
      'hme:900001',
      'hme:900002',
    ]);
    expect(foods[0]?.nutrients).toEqual({
      kcal: null,
      protein_g: null,
      carbs_g: null,
      fat_g: null,
      fibre_g: null,
      sugar_g: null,
      sodium_mg: null,
      micros: {},
    });
    expect(foods[0]?.rank).toBe(4);
    expect(foods[1]?.nutrients.kcal).toBe(100);
    expect(foods[1]?.nutrients.fibre_g).toBe(5);
    expect(foods[1]?.rank).toBeNull();
    expect(importer.counts().blank_kcal).toBe(1);
  });

  it('skips foods without a usable name and counts them', () => {
    const file = makeSource(
      [
        {id: 900001, kcal: 10},
        {id: 900002, kcal: 20},
        {id: 900003, kcal: 30},
      ],
      [
        {foodId: 900001, name: ''},
        {foodId: 900003, name: 'Test Kept Dish'},
      ],
    );
    const importer = new HealthifyImporter({
      file,
      corrections: {},
      knownZero: [],
      dryStaples: [],
    });
    expect(collect(importer).map(food => food.food_key)).toEqual([
      'hme:900003',
    ]);
    expect(importer.counts().skipped_no_name).toBe(2);
    expect(importer.counts().names_dropped_blank).toBe(1);
  });

  it('blocks impossible kcal and macros, including a known-macro lower bound', () => {
    const file = makeSource(
      [
        {id: 900001, kcal: 1000, protein: 60, carbs: 50, fats: 20},
        {id: 900002, kcal: 300, protein: 60, carbs: 30, fats: 20},
        {id: 900003, kcal: 300, protein: 50, carbs: 60, fats: ''},
        {id: 900004, kcal: 300, protein: 10, carbs: 20, fats: 10},
      ],
      [
        {foodId: 900001, name: 'Test Too Much'},
        {foodId: 900002, name: 'Test Too Many Macros'},
        {foodId: 900003, name: 'Test Half Known Macros'},
        {foodId: 900004, name: 'Test Fine Food'},
      ],
    );
    const importer = new HealthifyImporter({
      file,
      corrections: {},
      knownZero: [],
      dryStaples: [],
    });
    const foods = collect(importer);
    const byKey = new Map(foods.map(food => [food.food_key, food]));
    expect(byKey.get('hme:900001')?.blocked).toBe(true);
    expect(byKey.get('hme:900002')?.blocked).toBe(true);
    expect(byKey.get('hme:900003')?.blocked).toBe(true);
    expect(byKey.get('hme:900004')?.blocked).toBe(false);
    expect(importer.counts().blocked_over_900_kcal).toBe(1);
    expect(importer.counts().blocked_macros_over_105g).toBe(3);
    expect(importer.counts().blocked_foods).toBe(3);
  });

  it('drops serving weights that are not positive or have no unit', () => {
    const file = makeSource(
      [{id: 900001, kcal: 100, protein: 1, carbs: 1, fats: 1}],
      [{foodId: 900001, name: 'Test Weighted Food'}],
      [
        {foodId: 900001, unit: 'cup', grams: 100, rank: 1},
        {foodId: 900001, unit: 'pinch', grams: 0, rank: 2},
        {foodId: 900001, unit: 'dash', grams: -5, rank: 3},
        {foodId: 900001, unit: '', grams: 10, rank: 4},
        {foodId: 900001, unit: 'cup', grams: 50, rank: 5},
      ],
    );
    const importer = new HealthifyImporter({
      file,
      corrections: {},
      knownZero: [],
      dryStaples: [],
    });
    const food = collect(importer)[0];
    expect(food?.serving_weights).toEqual([
      {unit: 'cup', grams: 100},
      {unit: 'cup', grams: 50},
    ]);
    expect(importer.counts().dropped_serving_weight_nonpositive).toBe(2);
    expect(importer.counts().dropped_serving_weight_blank_unit).toBe(1);
    expect(importer.counts().serving_weights_emitted).toBe(2);
  });

  it('flags only known macros that disagree beyond the tolerance', () => {
    const file = makeSource(
      [
        {id: 900001, kcal: 600, protein: 10, carbs: 20, fats: 10},
        {id: 900002, kcal: 250, protein: 10, carbs: 20, fats: 10},
        {id: 900003, kcal: 10, protein: 1, carbs: 1, fats: 1},
        {id: 900004, kcal: 400, protein: '', carbs: 20, fats: 10},
        {id: 900005, kcal: '', protein: 10, carbs: 20, fats: 10},
        {id: 900006, kcal: 400, protein: 20, carbs: 40, fats: 10},
      ],
      [1, 2, 3, 4, 5, 6].map(index => ({
        foodId: 900000 + index,
        name: `Test Food ${index}`,
      })),
    );
    const importer = new HealthifyImporter({
      file,
      corrections: {},
      knownZero: [],
      dryStaples: [],
    });
    const foods = collect(importer);
    expect(foods[0]?.flags).toEqual(['kcal_macros_disagree']);
    expect(foods[1]?.flags).toEqual([]);
    expect(foods[2]?.flags).toEqual([]);
    expect(foods[3]?.flags).toEqual([]);
    expect(foods[4]?.flags).toEqual([]);
    expect(foods[5]?.flags).toEqual([]);
    expect(importer.counts().flagged_kcal_macros_disagree).toBe(1);
  });

  it('picks the expected main name, keeps aliases and pulls out a strong brand', () => {
    const file = makeSource(
      [
        {id: 900001, kcal: 100},
        {id: 900002, kcal: 200},
        {id: 900003, kcal: 100},
        {id: 900004, kcal: 500},
        {id: 900005, kcal: 200},
        {id: 900006, kcal: 200},
      ],
      [
        {foodId: 900001, name: 'Cooked Testgrain', canonical: 'Testgrain'},
        {foodId: 900001, name: 'Testgrain', canonical: 'Testgrain'},
        {foodId: 900001, name: 'Hot Testgrain', canonical: 'Testgrain'},
        {foodId: 900002, name: 'Crunch Roll, ZEPHYR', canonical: 'Crunch Roll'},
        {
          foodId: 900003,
          name: 'Crunch Porridge, ZEPHYR',
          canonical: 'Porridge',
        },
        {
          foodId: 900003,
          name: 'Crunch Porridge',
          canonical: 'Porridge',
        },
        {
          foodId: 900004,
          name: 'Testspread, salted',
          canonical: 'Testspread',
        },
        {
          foodId: 900004,
          name: 'Salted Testspread',
          canonical: 'Testspread',
        },
        {
          foodId: 900004,
          name: 'Testspread (Salted)',
          canonical: 'Testspread',
        },
        {
          foodId: 900005,
          name: 'Testmark Burger, Testmark',
          canonical: 'Burger',
        },
        {
          foodId: 900006,
          name: 'Testmark Wrap, Testmark',
          canonical: 'Wrap',
        },
      ],
    );
    const importer = new HealthifyImporter({
      file,
      corrections: {},
      knownZero: [],
      dryStaples: [],
    });
    const foods = collect(importer);
    const byKey = new Map(foods.map(food => [food.food_key, food]));
    expect(byKey.get('hme:900001')).toMatchObject({
      name: 'Testgrain',
      aliases: ['Cooked Testgrain', 'Hot Testgrain'],
    });
    expect(byKey.get('hme:900002')).toMatchObject({
      name: 'Crunch Roll',
      aliases: [],
      brand: 'ZEPHYR',
    });
    expect(byKey.get('hme:900003')).toMatchObject({
      name: 'Crunch Porridge',
      aliases: [],
      brand: 'ZEPHYR',
    });
    expect(byKey.get('hme:900004')?.name).toBe('Salted Testspread');
    expect(byKey.get('hme:900004')?.brand).toBeNull();
    expect(byKey.get('hme:900005')).toMatchObject({
      name: 'Testmark Burger',
      brand: 'Testmark',
    });
    expect(byKey.get('hme:900006')?.brand).toBe('Testmark');
  });

  it('sets kcal to 0 only for an exact zero-list name with blank kcal', () => {
    const file = makeSource(
      [
        {id: 900001},
        {id: 900002},
        {id: 900003, kcal: 5},
        {id: 900004},
        {id: 900005},
      ],
      [
        {foodId: 900001, name: 'Testwater'},
        {foodId: 900002, name: 'Testwater with Testmilk'},
        {foodId: 900003, name: 'Testzap'},
        {foodId: 900004, name: 'Testzap with Testfizz'},
        {
          foodId: 900005,
          name: 'Plain Testwater',
          canonical: 'Plain Testwater',
        },
        {foodId: 900005, name: 'Testwater', canonical: 'Testwater'},
      ],
    );
    const importer = new HealthifyImporter({
      file,
      corrections: {},
      knownZero: ['Testwater', 'Testzap', 'Testfizz'],
      dryStaples: [],
    });
    const foods = collect(importer);
    expect(foods[0]?.nutrients.kcal).toBe(0);
    expect(foods[0]?.nutrients.protein_g).toBeNull();
    expect(foods[1]?.nutrients.kcal).toBeNull();
    expect(foods[2]?.nutrients.kcal).toBe(5);
    expect(foods[3]?.nutrients.kcal).toBeNull();
    expect(foods[4]?.nutrients.kcal).toBe(0);
    expect(foods[4]?.name).toBe('Plain Testwater');
    expect(foods[4]?.aliases).toEqual(['Testwater']);
    expect(importer.counts().zero_kcal).toBe(2);
  });

  it('applies block, corrected values and remove_names before the other rules', () => {
    const corrections: Corrections = {
      'hme:900001': {block: true, reason: 'Blocked for test'},
      'hme:900002': {
        values: {kcal: 120, protein_g: 7},
        reason: 'Corrected for test',
      },
      'hme:900003': {
        remove_names: ['Testgrain', 'Cooked Testgrain'],
        reason: 'Cooked names for a dry food',
      },
      'hme:900004': {
        remove_names: ['Only Test Name'],
        reason: 'All names removed',
      },
    };
    const file = makeSource(
      [
        {id: 900001, kcal: 100, protein: 1, carbs: 1, fats: 1},
        {id: 900002, kcal: 1000, protein: 60, carbs: 30, fats: 15},
        {id: 900003, kcal: 350, protein: 20, carbs: 60, fats: 2},
        {id: 900004, kcal: 50},
      ],
      [
        {foodId: 900001, name: 'Test Blocked Food'},
        {foodId: 900002, name: 'Test Corrected Food'},
        {foodId: 900003, name: 'Testgrain', canonical: 'Testgrain'},
        {
          foodId: 900003,
          name: 'Cooked Testgrain',
          canonical: 'Testgrain',
        },
        {foodId: 900003, name: 'Hot Testgrain', canonical: 'Testgrain'},
        {foodId: 900004, name: 'Only Test Name'},
      ],
    );
    const importer = new HealthifyImporter({
      file,
      corrections,
      knownZero: [],
      dryStaples: [],
    });
    const foods = collect(importer);
    const byKey = new Map(foods.map(food => [food.food_key, food]));
    expect(byKey.get('hme:900001')?.blocked).toBe(true);
    expect(byKey.get('hme:900002')).toMatchObject({
      blocked: false,
      nutrients: {
        kcal: 120,
        protein_g: 7,
        carbs_g: 30,
        fat_g: 15,
      },
    });
    expect(byKey.get('hme:900003')).toMatchObject({
      name: 'Hot Testgrain',
      aliases: [],
    });
    expect(byKey.has('hme:900004')).toBe(false);
    expect(importer.counts()).toMatchObject({
      corrections_blocked: 1,
      corrections_values: 1,
      names_removed: 3,
      skipped_names_removed: 1,
      foods_emitted: 3,
      blocked_over_900_kcal: 0,
      blocked_macros_over_105g: 0,
    });
  });

  it('reports zero counts before iteration and throws for a missing source', () => {
    const missing = path.join(TEST_ROOT, 'missing-healthify.sqlite');
    const importer = new HealthifyImporter({
      file: missing,
      corrections: {},
      knownZero: [],
      dryStaples: [],
    });
    expect(importer.source).toBe('hme');
    expect(importer.counts().skipped_no_name).toBe(0);
    expect(() => collect(importer)).toThrow(
      `The Healthify database file "${missing}" does not exist.`,
    );
    expect(fs.existsSync(missing)).toBe(false);
  });

  it('gives a clear error when the database does not have the expected tables', () => {
    fs.mkdirSync(TEST_ROOT, {recursive: true});
    const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'healthify-tables-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'healthify.sqlite');
    const db = new Database(file);
    db.exec('CREATE TABLE other_table (_id INTEGER PRIMARY KEY)');
    db.close();
    const importer = new HealthifyImporter({
      file,
      corrections: {},
      knownZero: [],
      dryStaples: [],
    });
    expect(() => collect(importer)).toThrow(
      /does not have the expected tables/,
    );
    expect(() => collect(importer)).toThrow(/foods/);
  });

  it('gives a clear error when the database file is not SQLite', () => {
    fs.mkdirSync(TEST_ROOT, {recursive: true});
    const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'healthify-text-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'healthify.sqlite');
    fs.writeFileSync(file, 'not a database\n', 'utf8');
    const importer = new HealthifyImporter({
      file,
      corrections: {},
      knownZero: [],
      dryStaples: [],
    });
    expect(() => collect(importer)).toThrow(/not a SQLite database file/);
  });

  it('lists the database, corrections and name lists as input files', () => {
    const file = path.join(TEST_ROOT, 'input-list.sqlite');
    const corrections = path.join(TEST_ROOT, 'corrections.yaml');
    const importer = new HealthifyImporter({
      file,
      corrections: {},
      knownZero: [],
      dryStaples: [],
      correctionsFile: corrections,
    });
    expect(importer.inputFiles()).toEqual([
      {name: 'healthify.sqlite', path: file},
      {name: 'corrections.yaml', path: corrections},
      {
        name: 'known_zero.yaml',
        path: path.join(import.meta.dirname, 'known_zero.yaml'),
      },
      {
        name: 'dry_staples.yaml',
        path: path.join(import.meta.dirname, 'dry_staples.yaml'),
      },
    ]);
  });

  it('leaves out corrections from input files when there is no corrections file', () => {
    const file = path.join(TEST_ROOT, 'input-list.sqlite');
    const importer = new HealthifyImporter({
      file,
      knownZero: [],
      dryStaples: [],
    });
    expect(importer.inputFiles().map(input => input.name)).toEqual([
      'healthify.sqlite',
      'known_zero.yaml',
      'dry_staples.yaml',
    ]);
  });
});

describe('dry values under a cooked dish name', () => {
  it('flags only foods with a listed name and dry-level kcal', () => {
    const file = makeSource(
      [
        {id: 900001, kcal: 350, protein: 10, carbs: 70, fats: 5},
        {id: 900002, kcal: 120, protein: 5, carbs: 20, fats: 2},
        {id: 900003, kcal: 480, protein: 20, carbs: 50, fats: 20},
        {id: 900004, kcal: 350, protein: 10, carbs: 70, fats: 5},
        {id: 900005, kcal: 350, protein: 10, carbs: 70, fats: 5},
      ],
      [
        {foodId: 900001, name: 'Testgrain'},
        {foodId: 900002, name: 'Testgrain'},
        {foodId: 900003, name: 'Testgrain'},
        {foodId: 900004, name: 'Testgrain Crackers'},
        {foodId: 900005, name: 'Testgrain, Raw'},
      ],
    );
    const importer = new HealthifyImporter({
      file,
      corrections: {},
      knownZero: [],
      dryStaples: ['testgrain'],
    });
    const flagged = collect(importer)
      .filter(food => food.flags.includes('dry_values'))
      .map(food => food.food_key);
    expect(flagged).toEqual(['hme:900001', 'hme:900005']);
    expect(importer.counts().flagged_dry_values).toBe(2);
  });
});
