import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import type {CatalogFood} from '../core/contracts/catalog.ts';
import {UsdaImporter} from '../sources/usda/usda_importer.ts';
import {FileKeyHistory} from './key_history.ts';

interface StoredKey {
  readonly key: string;
  readonly name: string;
}

interface StoredHistory {
  readonly version: number;
  readonly foods: Record<string, StoredKey[]>;
}

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crumb-key-history-'));
  tempDirs.push(dir);
  return dir;
}

function food(foodKey: string, name: string, stableId?: string): CatalogFood {
  return {
    food_key: foodKey,
    name,
    aliases: [],
    brand: null,
    rank: null,
    nutrients: {
      kcal: null,
      protein_g: null,
      carbs_g: null,
      fat_g: null,
      fibre_g: null,
      sugar_g: null,
      sodium_mg: null,
      micros: {},
    },
    serving_weights: [],
    flags: [],
    blocked: false,
    ...(stableId === undefined ? {} : {stable_id: stableId}),
  };
}

function readHistory(file: string): StoredHistory {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as StoredHistory;
}

function errorOf(action: () => void): string {
  try {
    action();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return '';
}

function writeCsv(
  file: string,
  header: readonly string[],
  rows: readonly (readonly string[])[],
): void {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const lines = [header.join(','), ...rows.map(row => row.join(','))];
  fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
}

function writeUsdaSrFolder(
  dir: string,
  fdcId: string,
  ndb: string,
  description: string,
): void {
  writeCsv(
    path.join(dir, 'sr_legacy_food.csv'),
    ['fdc_id', 'NDB_number'],
    [[fdcId, ndb]],
  );
  writeCsv(
    path.join(dir, 'food.csv'),
    ['fdc_id', 'description', 'publication_date'],
    [[fdcId, description, '2024-01-01']],
  );
  writeCsv(path.join(dir, 'nutrient.csv'), ['id', 'unit_name'], []);
  writeCsv(
    path.join(dir, 'food_nutrient.csv'),
    ['fdc_id', 'nutrient_id', 'amount'],
    [],
  );
  writeCsv(
    path.join(dir, 'food_portion.csv'),
    ['fdc_id', 'amount', 'gram_weight'],
    [],
  );
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('FileKeyHistory', () => {
  it('starts with an empty history when the file is missing', () => {
    const file = path.join(tempDir(), 'food_keys.json');
    const history = new FileKeyHistory(file);
    expect(history.result()).toEqual({old_keys: new Map(), name_changed: []});
    history.save();
    expect(readHistory(file)).toEqual({version: 1, foods: {}});
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('ignores a food without a stable ID', () => {
    const file = path.join(tempDir(), 'food_keys.json');
    const history = new FileKeyHistory(file);
    history.add(food('usda:1', 'Test Dal'));
    expect(history.result().old_keys.size).toBe(0);
    history.save();
    expect(readHistory(file).foods).toEqual({});
  });

  it('throws when two foods in one build have the same stable ID', () => {
    const file = path.join(tempDir(), 'food_keys.json');
    const history = new FileKeyHistory(file);
    history.add(food('usda:1', 'Test Dal', 'sr_legacy/1'));
    expect(() =>
      history.add(food('usda:2', 'Test Beans', 'sr_legacy/1')),
    ).toThrow(/stable ID/);
  });

  it('maps an old key to a new key after a USDA release', () => {
    const file = path.join(tempDir(), 'food_keys.json');
    const first = new FileKeyHistory(file);
    first.add(food('usda:1', 'Test Lentils', 'sr_legacy/11090'));
    expect(first.result().old_keys.size).toBe(0);
    first.save();
    expect(readHistory(file)).toEqual({
      version: 1,
      foods: {
        'sr_legacy/11090': [{key: 'usda:1', name: 'Test Lentils'}],
      },
    });

    const second = new FileKeyHistory(file);
    second.add(food('usda:2', 'Test Lentils', 'sr_legacy/11090'));
    expect(second.result()).toEqual({
      old_keys: new Map([['usda:1', 'usda:2']]),
      name_changed: [],
    });
    second.save();
    expect(readHistory(file).foods['sr_legacy/11090']).toEqual([
      {key: 'usda:1', name: 'Test Lentils'},
      {key: 'usda:2', name: 'Test Lentils'},
    ]);
  });

  it('maps all earlier keys to the present key across three releases', () => {
    const file = path.join(tempDir(), 'food_keys.json');
    const build = (foodKey: string) => {
      const history = new FileKeyHistory(file);
      history.add(food(foodKey, 'Test Oats', 'sr_legacy/7'));
      const result = history.result();
      history.save();
      return result;
    };
    expect(build('usda:1').old_keys.size).toBe(0);
    expect(build('usda:2').old_keys).toEqual(new Map([['usda:1', 'usda:2']]));
    const third = build('usda:3');
    expect(third.old_keys).toEqual(
      new Map([
        ['usda:1', 'usda:3'],
        ['usda:2', 'usda:3'],
      ]),
    );
    expect(third.name_changed).toEqual([]);
    expect(
      readHistory(file).foods['sr_legacy/7']?.map(record => record.key),
    ).toEqual(['usda:1', 'usda:2', 'usda:3']);
  });

  it('does not connect an old key when the name changed', () => {
    const file = path.join(tempDir(), 'food_keys.json');
    const first = new FileKeyHistory(file);
    first.add(food('usda:1', 'Test Dal', 'sr_legacy/1'));
    first.save();

    const second = new FileKeyHistory(file);
    second.add(food('usda:2', 'Test Dal New', 'sr_legacy/1'));
    const result = second.result();
    expect(result.old_keys.size).toBe(0);
    expect(result.name_changed).toEqual([
      {
        stable_id: 'sr_legacy/1',
        old_key: 'usda:1',
        old_name: 'Test Dal',
        new_key: 'usda:2',
        new_name: 'Test Dal New',
      },
    ]);
    second.save();
    expect(readHistory(file).foods['sr_legacy/1']).toEqual([
      {key: 'usda:1', name: 'Test Dal'},
      {key: 'usda:2', name: 'Test Dal New'},
    ]);

    const third = new FileKeyHistory(file);
    third.add(food('usda:3', 'test  dal new!', 'sr_legacy/1'));
    const thirdResult = third.result();
    expect(thirdResult.old_keys).toEqual(new Map([['usda:2', 'usda:3']]));
    expect(thirdResult.name_changed).toEqual([
      {
        stable_id: 'sr_legacy/1',
        old_key: 'usda:1',
        old_name: 'Test Dal',
        new_key: 'usda:3',
        new_name: 'test  dal new!',
      },
    ]);
  });

  it('keeps the newest name when the present key did not change', () => {
    const file = path.join(tempDir(), 'food_keys.json');
    const first = new FileKeyHistory(file);
    first.add(food('usda:1', 'Old Name', 'sr_legacy/1'));
    first.save();

    const second = new FileKeyHistory(file);
    second.add(food('usda:1', 'New Name', 'sr_legacy/1'));
    expect(second.result()).toEqual({old_keys: new Map(), name_changed: []});
    second.save();
    expect(readHistory(file).foods['sr_legacy/1']).toEqual([
      {key: 'usda:1', name: 'New Name'},
    ]);
  });

  it('never connects a present key when a food returns to an old key', () => {
    const file = path.join(tempDir(), 'food_keys.json');
    for (const foodKey of ['usda:1', 'usda:2']) {
      const history = new FileKeyHistory(file);
      history.add(food(foodKey, 'Test Dal', 'sr_legacy/1'));
      history.save();
    }
    const returning = new FileKeyHistory(file);
    returning.add(food('usda:1', 'Test Dal', 'sr_legacy/1'));
    const result = returning.result();
    expect(result.old_keys).toEqual(new Map([['usda:2', 'usda:1']]));
    expect(result.old_keys.has('usda:1')).toBe(false);
    returning.save();
    expect(
      readHistory(file).foods['sr_legacy/1']?.map(record => record.key),
    ).toEqual(['usda:1', 'usda:2']);
  });

  it('keeps the foods that are not in a build', () => {
    const file = path.join(tempDir(), 'food_keys.json');
    const both = new FileKeyHistory(file);
    both.add(food('usda:1', 'Test Lentils', 'sr_legacy/1'));
    both.add(food('usda:10', 'Test Beans', 'foundation/10'));
    both.save();

    const onlyFoundation = new FileKeyHistory(file);
    onlyFoundation.add(food('usda:11', 'Test Beans', 'foundation/10'));
    expect(onlyFoundation.result().old_keys).toEqual(
      new Map([['usda:10', 'usda:11']]),
    );
    onlyFoundation.save();
    expect(readHistory(file).foods).toEqual({
      'foundation/10': [
        {key: 'usda:10', name: 'Test Beans'},
        {key: 'usda:11', name: 'Test Beans'},
      ],
      'sr_legacy/1': [{key: 'usda:1', name: 'Test Lentils'}],
    });
  });

  it('does not connect an old key that two stable IDs claim', () => {
    const file = path.join(tempDir(), 'food_keys.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        foods: {
          'foundation/1': [{key: 'usda:9', name: 'Shared Name'}],
          'sr_legacy/1': [{key: 'usda:9', name: 'Shared Name'}],
        },
      }),
    );
    const history = new FileKeyHistory(file);
    history.add(food('usda:1', 'Shared Name', 'sr_legacy/1'));
    history.add(food('usda:2', 'Shared Name', 'foundation/1'));
    expect(history.result().old_keys.size).toBe(0);
  });

  it('never puts the key of an unkeyed food in old_keys', () => {
    const file = path.join(tempDir(), 'food_keys.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        foods: {
          'sr_legacy/1': [{key: 'usda:9', name: 'Test Dal'}],
        },
      }),
    );
    const history = new FileKeyHistory(file);
    history.add(food('usda:9', 'Test Dal'));
    history.add(food('usda:2', 'Test Dal', 'sr_legacy/1'));
    const result = history.result();
    expect(result.old_keys.size).toBe(0);
    expect(result.name_changed).toEqual([]);
  });

  it('never puts the present key of another food in old_keys', () => {
    const file = path.join(tempDir(), 'food_keys.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        foods: {
          'sr_legacy/1': [{key: 'usda:9', name: 'Test Dal'}],
        },
      }),
    );
    const history = new FileKeyHistory(file);
    history.add(food('usda:2', 'Test Dal', 'sr_legacy/1'));
    history.add(food('usda:9', 'Test Dal', 'foundation/2'));
    expect(history.result().old_keys.size).toBe(0);
  });

  it('refuses a damaged key history file and does not replace it', () => {
    const file = path.join(tempDir(), 'food_keys.json');
    fs.writeFileSync(file, '{', 'utf8');
    const message = errorOf(() => new FileKeyHistory(file));
    expect(message).toContain(file);
    expect(message).toContain('Correct the file or move it away');
    expect(fs.readFileSync(file, 'utf8')).toBe('{');

    fs.writeFileSync(file, JSON.stringify({version: 1, foods: []}), 'utf8');
    expect(errorOf(() => new FileKeyHistory(file))).toContain(file);
    expect(fs.readFileSync(file, 'utf8')).toContain('"foods":[]');
  });

  it('refuses an unknown key history version and does not replace it', () => {
    const file = path.join(tempDir(), 'food_keys.json');
    fs.writeFileSync(file, JSON.stringify({version: 2, foods: {}}), 'utf8');
    const message = errorOf(() => new FileKeyHistory(file));
    expect(message).toContain(file);
    expect(message).toContain('version 2');
    expect(message).toContain('newer Crumb');
    expect(fs.readFileSync(file, 'utf8')).toContain('"version":2');
  });

  it('writes sorted keys with mode 0600 and no temporary file', () => {
    const dir = tempDir();
    const file = path.join(dir, 'food_keys.json');
    const history = new FileKeyHistory(file);
    history.add(food('usda:2', 'Test Beans', 'sr_legacy/2'));
    history.add(food('usda:1', 'Test Dal', 'foundation/1'));
    history.save();
    expect(Object.keys(readHistory(file).foods)).toEqual([
      'foundation/1',
      'sr_legacy/2',
    ]);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir)).toEqual(['food_keys.json']);
  });

  it('does not change the file when the content is the same', () => {
    const file = path.join(tempDir(), 'food_keys.json');
    const first = new FileKeyHistory(file);
    first.add(food('usda:1', 'Test Dal', 'sr_legacy/1'));
    first.save();
    const before = fs.statSync(file);

    const second = new FileKeyHistory(file);
    second.add(food('usda:1', 'Test Dal', 'sr_legacy/1'));
    second.save();
    const after = fs.statSync(file);
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  it('maps keys from two small USDA release folders', () => {
    const firstDir = tempDir();
    const secondDir = tempDir();
    writeUsdaSrFolder(firstDir, '1', '11090', 'Test Lentils dry');
    writeUsdaSrFolder(secondDir, '2', ' 11090 ', 'Test Lentils dry');
    const file = path.join(tempDir(), 'food_keys.json');

    const first = new FileKeyHistory(file);
    for (const item of new UsdaImporter({srLegacyDir: firstDir}).foods()) {
      first.add(item);
    }
    first.save();

    const second = new FileKeyHistory(file);
    for (const item of new UsdaImporter({srLegacyDir: secondDir}).foods()) {
      second.add(item);
    }
    expect(second.result().old_keys).toEqual(new Map([['usda:1', 'usda:2']]));
    second.save();
    expect(readHistory(file).foods['sr_legacy/11090']).toEqual([
      {key: 'usda:1', name: 'Test Lentils dry'},
      {key: 'usda:2', name: 'Test Lentils dry'},
    ]);
  });
});
