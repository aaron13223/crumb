import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {openDatabase} from '../db/open.ts';

const COMMAND = path.join(import.meta.dirname, 'line_differences_command.ts');
const AT = '2026-12-27T10:00:00Z';
const dirs: string[] = [];

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crumb-lines-'));
  dirs.push(dir);
  return dir;
}

function runCommand(args: readonly string[], dataDir: string) {
  return spawnSync(process.execPath, [COMMAND, ...args], {
    env: {...process.env, CRUMB_DATA_DIR: dataDir},
    encoding: 'utf8',
  });
}

/** One own food, one recipe, one saved meal and one deleted recipe. */
function makeData(dir: string): string {
  const file = path.join(dir, 'main.db');
  const db = openDatabase(file, 'main');
  db.prepare(
    `INSERT INTO own_foods (id, name, basis, nutrients_json,
       serving_weights_json, created_at, updated_at)
     VALUES ('own:stew', 'Moon Stew', 'per_100g', '{}',
       '[{"unit":"katori","grams":150}]', ?, ?)`,
  ).run(AT, AT);
  const recipe = db.prepare(
    `INSERT INTO recipes (id, name, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  recipe.run('recipe:soup', 'Comet Soup', AT, AT, null);
  recipe.run('recipe:old', 'Old Soup', AT, AT, AT);
  db.prepare(
    `INSERT INTO saved_meals (id, name, created_at, updated_at)
     VALUES ('meal:lunch', 'Orbit Lunch', ?, ?)`,
  ).run(AT, AT);
  const line = db.prepare(
    `INSERT INTO ingredient_lines (id, recipe_id, meal_id, position, food_key,
       name, amount, unit, grams, nutrients_json)
     VALUES (?, ?, ?, ?, 'own:stew', 'Moon Stew', ?, ?, ?, '{}')`,
  );
  line.run('line:bad', 'recipe:soup', null, 0, 100, 'g', 300);
  line.run('line:good', 'recipe:soup', null, 1, 2, 'katori', 300);
  line.run('line:deleted', 'recipe:old', null, 0, 100, 'g', 300);
  line.run('line:meal', null, 'meal:lunch', 0, 2, 'katori', 100);
  db.close();
  return file;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('recipe line check command', () => {
  it('lists the differences and changes nothing', () => {
    const dir = makeDir();
    const file = makeData(dir);
    const before = fs.readFileSync(file);

    const result = runCommand(['--dir', dir], makeDir());

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      'Recipe "Comet Soup" (recipe:soup), line "Moon Stew" (line:bad): ' +
        'amount 100, unit "g", stored grams 300, expected grams 100.',
    );
    expect(result.stdout).toContain(
      'Saved meal "Orbit Lunch" (meal:lunch), line "Moon Stew" (line:meal): ' +
        'amount 2, unit "katori", stored grams 100, expected grams 300.',
    );
    expect(result.stdout).toContain('Found 2 lines with a difference.');
    expect(result.stdout).not.toContain('line:deleted');
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(fs.existsSync(path.join(dir, 'restaurants.db'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'catalog'))).toBe(false);
  });

  it('uses CRUMB_DATA_DIR and creates nothing without a database', () => {
    const dir = path.join(makeDir(), 'data');
    const result = runCommand([], dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('There is no database');
    expect(fs.existsSync(dir)).toBe(false);
  });

  it.each([
    [1, 'Start the Crumb server'],
    [999, 'Update Crumb'],
  ])('refuses schema version %i without a migration', (version, advice) => {
    const dir = makeDir();
    const file = makeData(dir);
    const db = openDatabase(file, 'main');
    db.pragma(`user_version = ${version}`);
    db.close();
    const before = fs.readFileSync(file);

    // A migration of `openDatabase` must not run here.
    const result = runCommand([], dir);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`version ${version}`);
    expect(result.stderr).toContain(advice);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });
});
