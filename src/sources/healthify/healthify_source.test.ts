/** @fileoverview Tests for the Healthify importer factory. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {afterEach, describe, expect, it} from 'vitest';
import type {CatalogFood} from '../../core/contracts/catalog.ts';
import {createHealthifyImporter} from './healthify_source.ts';

const TEST_ROOT = path.join(os.tmpdir(), 'crumb-test-tmp');
const tempDirs: string[] = [];

interface SourceFood {
  readonly id: number;
  readonly kcal?: number;
  readonly protein?: number;
  readonly fats?: number;
  readonly carbs?: number;
}

interface SourceName {
  readonly foodId: number;
  readonly name: string;
}

function tempDir(prefix: string): string {
  fs.mkdirSync(TEST_ROOT, {recursive: true});
  const dir = fs.mkdtempSync(path.join(TEST_ROOT, prefix));
  tempDirs.push(dir);
  return dir;
}

function makeDatabase(
  foods: readonly SourceFood[],
  names: readonly SourceName[],
): string {
  const dir = tempDir('healthify-source-');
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
      4,
      food.kcal ?? '',
      food.protein ?? '',
      food.fats ?? '',
      food.carbs ?? '',
      '',
    );
  }
  const insertName = db.prepare(
    'INSERT INTO foodnames_v2 (food_id, food_name, canonical_food_name) VALUES (?, ?, ?)',
  );
  for (const name of names) {
    insertName.run(name.foodId, name.name, name.name);
  }
  db.close();
  return file;
}

function writeCorrections(contents: string): string {
  const dir = tempDir('healthify-corrections-');
  const file = path.join(dir, 'corrections.yaml');
  fs.writeFileSync(file, contents, 'utf8');
  return file;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('createHealthifyImporter', () => {
  it('loads the two name lists from its own folder', () => {
    const file = makeDatabase(
      [{id: 900001}, {id: 900002, kcal: 400, protein: 1, carbs: 1, fats: 1}],
      [
        {foodId: 900001, name: 'Salt'},
        {foodId: 900002, name: 'Rice'},
      ],
    );
    const importer = createHealthifyImporter({path: file, corrections: null});
    const foods = [...importer.foods()];
    expect(foods[0]?.food_key).toBe('hme:900001');
    expect(foods[0]?.nutrients.kcal).toBe(0);
    expect(foods[1]?.food_key).toBe('hme:900002');
    expect(foods[1]?.flags).toContain('dry_values');
  });

  it('loads a corrections file and reports it as an input file', () => {
    const file = makeDatabase(
      [
        {id: 900001, kcal: 100},
        {id: 900002, kcal: 500},
      ],
      [
        {foodId: 900001, name: 'Test Blocked Food'},
        {foodId: 900002, name: 'Test Corrected Food'},
      ],
    );
    const corrections = writeCorrections(
      [
        'hme:900001:',
        '  block: true',
        '  reason: "Blocked for test"',
        'hme:900002:',
        '  values:',
        '    kcal: 120',
        '  reason: "Corrected for test"',
        '',
      ].join('\n'),
    );
    const importer = createHealthifyImporter({
      path: file,
      corrections,
    });
    const foods: CatalogFood[] = [...importer.foods()];
    expect(foods[0]?.blocked).toBe(true);
    expect(foods[1]?.nutrients.kcal).toBe(120);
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

  it('uses no corrections when the corrections field is null', () => {
    const file = makeDatabase(
      [{id: 900001, kcal: 100}],
      [{foodId: 900001, name: 'Test Open Food'}],
    );
    const importer = createHealthifyImporter({path: file, corrections: null});
    const foods = [...importer.foods()];
    expect(foods[0]?.blocked).toBe(false);
    expect(foods[0]?.nutrients.kcal).toBe(100);
    expect(importer.inputFiles().map(input => input.name)).toEqual([
      'healthify.sqlite',
      'known_zero.yaml',
      'dry_staples.yaml',
    ]);
  });

  it('gives a clear error when the database file is missing', () => {
    const dir = tempDir('healthify-missing-');
    const file = path.join(dir, 'missing.sqlite');
    const importer = createHealthifyImporter({path: file, corrections: null});
    expect(() => [...importer.foods()]).toThrow(
      `The Healthify database file "${file}" does not exist.`,
    );
    expect(fs.existsSync(file)).toBe(false);
  });

  it('gives a clear error when the database has no expected tables', () => {
    const dir = tempDir('healthify-missing-tables-');
    const file = path.join(dir, 'healthify.sqlite');
    const db = new Database(file);
    db.exec('CREATE TABLE other_table (_id INTEGER PRIMARY KEY)');
    db.close();
    const importer = createHealthifyImporter({path: file, corrections: null});
    expect(() => [...importer.foods()]).toThrow(
      /does not have the expected tables/,
    );
    expect(() => [...importer.foods()]).toThrow(/foods/);
  });
});
