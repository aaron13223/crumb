/** @fileoverview Tests for the YAML menu import command. */
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import type {MenuItem} from '../../schemas/restaurants.ts';
import {openDatabase} from '../db/open.ts';
import {SqliteRestaurantService} from './restaurant_service.ts';

const COMMAND = path.join(import.meta.dirname, 'import_command.ts');
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crumb-menu-import-'));
  tempDirs.push(dir);
  return dir;
}

function runCommand(
  args: readonly string[],
  cwd?: string,
  env?: NodeJS.ProcessEnv,
): {status: number | null; stdout: string; stderr: string} {
  const result = spawnSync(process.execPath, [COMMAND, ...args], {
    cwd,
    env,
    encoding: 'utf8',
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function readItem(dbPath: string, id: string): MenuItem {
  const db = openDatabase(dbPath, 'restaurants');
  try {
    return new SqliteRestaurantService(db).view(id);
  } finally {
    db.close();
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('menu import command', () => {
  it('saves a valid YAML file and prints the number of items', () => {
    const dir = makeTempDir();
    const menuPath = path.join(dir, 'menu.yaml');
    const dataDir = path.join(dir, 'data');
    fs.writeFileSync(
      menuPath,
      `restaurant:
  name: Blue Tokai
source:
  kind: official
  url: https://example.test/menu
  checked_on: 2026-12-27
items:
  - name: Oat Latte
    sizes:
      - label: Regular
        ml: 300
        nutrients:
          kcal: 120
  - name: Cold Brew
    sizes:
      - label: Bottle
        grams: 350
`,
    );
    const result = runCommand([menuPath, '--dir', dataDir]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Saved 2 menu items');
    expect(result.stderr).toBe('');

    const item = readItem(
      path.join(dataDir, 'restaurants.db'),
      'menu:blue-tokai/oat-latte',
    );
    const regular = item.sizes.find(size => size.label === 'Regular');
    expect(regular?.checked_on).toBe('2026-12-27');
    expect(regular?.source_kind).toBe('official');
    expect(regular?.source_url).toBe('https://example.test/menu');
    expect(regular?.ml).toBe(300);
  });

  it('prints the path of every wrong field and writes nothing', () => {
    const dir = makeTempDir();
    const menuPath = path.join(dir, 'bad.yaml');
    const dataDir = path.join(dir, 'data');
    fs.writeFileSync(
      menuPath,
      `restaurant:
  name: Blue Tokai
items:
  - name: Bad Item
    sizes:
      - label: Regular
        grams: -2
        nutrients:
          kcal: -5
`,
    );
    const result = runCommand([menuPath, '--dir', dataDir]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('items.0.sizes.0.grams');
    expect(result.stderr).toContain('items.0.sizes.0.nutrients.kcal');
    expect(fs.existsSync(path.join(dataDir, 'restaurants.db'))).toBe(false);
  });

  it('uses CRUMB_DATA_DIR, then ./var, when --dir is absent', () => {
    const work = makeTempDir();
    const dataDir = path.join(work, 'env-data');
    fs.writeFileSync(
      path.join(work, 'menu.yaml'),
      `restaurant:
  name: Blue Tokai
items:
  - name: Oat Latte
    sizes:
      - label: Regular
`,
    );
    const envWithDir: NodeJS.ProcessEnv = {
      ...process.env,
      CRUMB_DATA_DIR: dataDir,
    };
    const fromEnv = runCommand(['menu.yaml'], work, envWithDir);
    expect(fromEnv.status).toBe(0);
    expect(fs.existsSync(path.join(dataDir, 'restaurants.db'))).toBe(true);

    const envWithoutDir: NodeJS.ProcessEnv = {...process.env};
    delete envWithoutDir['CRUMB_DATA_DIR'];
    const fromDefault = runCommand(['menu.yaml'], work, envWithoutDir);
    expect(fromDefault.status).toBe(0);
    expect(fs.existsSync(path.join(work, 'var', 'restaurants.db'))).toBe(true);
  });

  it('reports malformed YAML with a failing status', () => {
    const dir = makeTempDir();
    const menuPath = path.join(dir, 'broken.yaml');
    fs.writeFileSync(menuPath, 'restaurant: [not closed\n');
    const result = runCommand([menuPath, '--dir', path.join(dir, 'data')]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('YAML');
  });
});
