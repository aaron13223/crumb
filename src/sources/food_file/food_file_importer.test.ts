import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {FoodFileImporter} from './food_file_importer.ts';

const dirs: string[] = [];

function foodFile(...lines: readonly unknown[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crumb-food-file-'));
  dirs.push(dir);
  const file = path.join(dir, 'foods.jsonl');
  const text = lines.map(line =>
    typeof line === 'string' ? line : JSON.stringify(line),
  );
  fs.writeFileSync(file, text.join('\n'));
  return file;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, {recursive: true});
});

describe('FoodFileImporter', () => {
  it('reads foods, keeps unknown values null and counts them', () => {
    const importer = new FoodFileImporter(
      foodFile(
        {
          food_key: 'demo:1',
          name: 'Test Dal',
          aliases: ['Test Lentils'],
          rank: 4,
          nutrients: {kcal: 90, protein_g: 6},
          serving_weights: [{unit: 'katori', grams: 150}],
          flags: ['dry_values'],
        },
        '',
        {food_key: 'demo:b2', name: 'टेस्ट', blocked: true},
      ),
    );
    expect(importer.source).toBe('demo');
    const [dal, other] = [...importer.foods()];
    expect(dal).toMatchObject({
      food_key: 'demo:1',
      nutrients: {kcal: 90, protein_g: 6, fat_g: null, micros: {}},
      serving_weights: [{unit: 'katori', grams: 150}],
      blocked: false,
    });
    expect(other).toMatchObject({name: 'टेस्ट', brand: null, blocked: true});
    expect(other?.nutrients.kcal).toBeNull();
    expect(importer.counts()).toEqual({foods: 2, blocked: 1, no_kcal: 1});
  });

  it('reads a file that is larger than one read', () => {
    const lines = Array.from({length: 9000}, (unused, index) => ({
      food_key: `demo:${index}`,
      name: `खाना ${'x'.repeat(100)} ${index}`,
    }));
    const foods = [...new FoodFileImporter(foodFile(...lines)).foods()];
    expect(foods.map(food => food.name)).toEqual(lines.map(line => line.name));
  });

  it('names the line of a mistake', () => {
    const good = {food_key: 'demo:1', name: 'A'};
    const read = (second: unknown) => () => [
      ...new FoodFileImporter(foodFile(good, second)).foods(),
    ];
    expect(read('{')).toThrow(/Line 2 .*not JSON/);
    expect(read({food_key: 'demo:2'})).toThrow(/Line 2 [\s\S]*name/);
    expect(read({...good, food_key: 'demo:2', kcal: 5})).toThrow(/kcal/);
    expect(read({...good, food_key: 'else:2'})).toThrow(/start with "demo:"/);
    expect(read(good)).toThrow(/two times/);
    expect(read({...good, food_key: 'demo:2', nutrients: {kcal: -1}})).toThrow(
      /Line 2/,
    );
  });

  it('rejects a rank that is not a whole SQLite integer', () => {
    const good = {food_key: 'demo:1', name: 'Test Dal'};
    const read = (rank: unknown) => () => [
      ...new FoodFileImporter(
        foodFile(good, {...good, food_key: 'demo:2', rank}),
      ).foods(),
    ];
    expect(read(1.5)).toThrow(/Line 2/);
    expect(read(1.5)).toThrow(/rank/);
    expect(read(1e20)).toThrow(/Line 2/);
    expect(read(2 ** 63)).toThrow(/Line 2/);
    expect(read('4')).toThrow(/Line 2/);
    expect(read(4)).not.toThrow();
    expect(read(-5)).not.toThrow();
    expect(read(null)).not.toThrow();
    expect(read(Number.MAX_SAFE_INTEGER)).not.toThrow();
  });

  it('refuses reserved prefixes and empty files', () => {
    for (const key of [
      'own:1',
      'menu:a',
      'entry:1',
      'recipe:1',
      'image:1',
      'Demo:1',
    ]) {
      const file = foodFile({food_key: key, name: 'A'});
      expect(() => new FoodFileImporter(file), key).toThrow(/Line 1/);
    }
    expect(() => new FoodFileImporter(foodFile(''))).toThrow(/no foods/);
  });
});
