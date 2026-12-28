/** @fileoverview A small catalog of invented foods. No real product data. */
import Database from 'better-sqlite3';
import type {
  CatalogFood,
  CatalogStore,
} from '../../src/core/contracts/catalog.ts';
import {
  writeCatalog,
  writeOldKeys,
  writeSources,
} from '../../src/core/db/catalog_writer.ts';
import {migrate} from '../../src/core/db/migrate.ts';

type Row = [
  key: string,
  names: string,
  brand: string | null,
  rank: number | null,
  kcal: number | null,
  protein: number | null,
  carbs: number | null,
  fat: number | null,
  weights: string,
  flags?: string,
];

/** names: main name first, separated by "|". weights: "unit=grams,...". */
const ROWS: Row[] = [
  [
    'demo:1',
    'Dal|Cooked Tur Dal',
    null,
    1,
    110,
    6.8,
    15,
    3,
    'katori=150,bowl=250',
  ],
  ['demo:2', 'Dal Tadka', null, 2, 130, 6.5, 14, 5.5, 'katori=150'],
  ['demo:3', 'Dal Makhani', null, 3, 170, 6.5, 13, 10, 'katori=150'],
  ['demo:4', 'Moong Dal|Mung Dal', null, 4, 105, 7, 14, 2.5, 'katori=150'],
  ['demo:5', 'Roti|Chapati|Phulka', null, 1, 290, 9, 55, 4, 'piece=35'],
  ['demo:6', 'Butter Roti', null, 3, 340, 8, 50, 12, 'piece=40'],
  [
    'demo:7',
    'Rice|Steamed Rice',
    null,
    1,
    130,
    2.7,
    28,
    0.3,
    'katori=150,cup=150',
  ],
  ['demo:8', 'Fried Rice', null, 4, 170, 4, 28, 5, 'plate=300'],
  [
    'demo:9',
    'Curd|Dahi|Plain Yogurt',
    null,
    1,
    62,
    3.3,
    4.7,
    3.3,
    'katori=150',
  ],
  ['demo:10', 'Curd Rice', null, 4, 110, 3, 17, 3, 'bowl=250'],
  ['demo:11', 'Paneer|Cottage Cheese', null, 2, 300, 18, 4, 24, 'piece=30'],
  ['demo:12', 'Paneer Butter Masala', null, 3, 220, 8, 8, 17, 'katori=150'],
  ['demo:13', 'Idli', null, 2, 130, 4.5, 26, 0.4, 'piece=40'],
  ['demo:14', 'Dosa', null, 2, 170, 4, 28, 5, 'piece=100'],
  ['demo:15', 'Masala Dosa', null, 2, 180, 4, 30, 5.5, 'piece=120'],
  ['demo:16', 'Banana', null, 1, 89, 1.1, 22.8, 0.3, 'medium=118,small=101'],
  ['demo:17', 'Banana Milkshake', null, 4, 90, 3, 14, 2.5, 'glass=250'],
  ['demo:18', 'Boiled Egg|Egg', null, 1, 155, 12.6, 1.1, 10.6, 'piece=50'],
  ['demo:19', 'Egg White', null, 3, 52, 10.9, 0.7, 0.2, 'piece=33'],
  ['demo:20', 'Milk', null, 1, 62, 3.2, 4.8, 3.3, 'glass=250,cup=240'],
  ['demo:21', 'Tea with Milk|Chai', null, 1, 40, 1, 6, 1.2, 'cup=150'],
  ['demo:22', 'Green Tea', null, 5, 0, 0, 0, 0, 'cup=240'],
  ['demo:23', 'Black Coffee', null, 5, 2, 0.1, 0, 0, 'cup=240'],
  ['demo:24', 'Water', null, 1, 0, 0, 0, 0, 'glass=250'],
  // The exact name has no kcal. The longer name must not win.
  ['demo:25', 'Diet Cola', 'Fizzco', 6, null, null, null, null, 'can=330'],
  ['demo:26', 'Rum with Diet Cola', null, 9, 90, 0, 1, 0, 'glass=250'],
  // One brand, many foods that contain the request words.
  [
    'demo:27',
    'Zapper Burger, Cluckers',
    'Cluckers',
    5,
    240,
    12,
    24,
    11,
    'piece=190',
  ],
  [
    'demo:28',
    'Zapper Burger Box, Cluckers',
    'Cluckers',
    null,
    260,
    10,
    30,
    12,
    'serving=450',
  ],
  [
    'demo:29',
    'Zapper Porridge, Cluckers',
    'Cluckers',
    null,
    90,
    3,
    14,
    2,
    'bowl=250',
  ],
  [
    'demo:30',
    'Zapper Wrap, Cluckers',
    'Cluckers',
    null,
    250,
    11,
    27,
    11,
    'piece=180',
  ],
  ['demo:31', 'Oat Crunch Bar', 'Nibblewell', 5, 420, 10, 60, 14, 'bar=40'],
  [
    'demo:32',
    'Oat Crunch Bar Dark Chocolate',
    'Nibblewell',
    6,
    450,
    9,
    58,
    19,
    'bar=40',
  ],
  ['demo:33', 'Whey Protein', null, 2, 400, 78, 8, 6, 'scoop=32'],
  [
    'demo:34',
    'Whey Protein Vanilla',
    'Liftmore',
    3,
    390,
    75,
    10,
    6,
    'scoop=33',
  ],
  ['demo:35', 'Samosa', null, 2, 310, 5, 32, 18, 'piece=60'],
  ['demo:36', 'Margherita Pizza', null, 2, 250, 11, 31, 9, 'slice=100'],
  ['demo:37', 'Peanut Butter', null, 3, 590, 24, 20, 49, 'tbsp=16'],
  // Same words, very different kcal: never sure.
  ['demo:38', 'Granola', 'Nibblewell', 5, 380, 9, 65, 9, 'bowl=50'],
  ['demo:39', 'Granola', 'Morningly', 5, 520, 12, 55, 28, 'bowl=50'],
  // Marked data.
  [
    'demo:40',
    'Mystery Laddu',
    null,
    7,
    200,
    30,
    60,
    20,
    'piece=40',
    'kcal_macros_disagree',
  ],
  [
    'demo:41',
    'Impossible Ghee Ball',
    null,
    7,
    1400,
    0,
    0,
    100,
    'piece=20',
    'blocked',
  ],
  ['demo:42', 'Homemade Chutney', null, 7, 95, 2, 9, 5, ''],
  [
    'usda:101',
    'Broccoli, raw',
    null,
    null,
    34,
    2.8,
    6.6,
    0.4,
    'cup chopped=91',
  ],
  [
    'usda:102',
    'Broccoli, cooked, boiled',
    null,
    null,
    35,
    2.4,
    7.2,
    0.4,
    'cup=156',
  ],
  ['usda:103', 'Chickpeas, dry', null, null, 378, 20.5, 63, 6, 'cup=200'],
  [
    'usda:104',
    'Chickpeas, cooked, boiled',
    null,
    null,
    164,
    8.9,
    27.4,
    2.6,
    'cup=164',
  ],
  ['usda:105', 'Almonds', null, null, 579, 21.2, 21.6, 49.9, 'oz=28.35'],
  ['usda:106', 'Avocado, raw', null, null, 160, 2, 8.5, 14.7, 'cup sliced=146'],
  ['usda:107', 'Oats, dry', null, null, 379, 13.2, 67.7, 6.5, 'cup=81'],
  ['usda:108', 'Olive oil', null, null, 884, 0, 0, 100, 'tbsp=13.5'],
];

/** The invented foods, in the form an importer gives. */
export const FIXTURE_FOODS: readonly CatalogFood[] = ROWS.map(row => {
  const [key, names, brand, rank, kcal, protein, carbs, fat, weights, flag] =
    row;
  const [name = '', ...aliases] = names.split('|');
  return {
    food_key: key,
    name,
    aliases,
    brand,
    rank,
    nutrients: {
      kcal,
      protein_g: protein,
      carbs_g: carbs,
      fat_g: fat,
      fibre_g: null,
      sugar_g: null,
      sodium_mg: null,
      micros: {},
    },
    serving_weights: weights
      .split(',')
      .filter(w => w !== '')
      .map(w => {
        const [unit = '', grams = ''] = w.split('=');
        return {unit, grams: Number(grams)};
      }),
    flags: flag === undefined || flag === 'blocked' ? [] : [flag],
    blocked: flag === 'blocked',
  };
});

/**
 * An open in-memory catalog with the invented foods. The sources have the
 * order of the foods. `oldKeys` goes from old key to present key.
 */
export function fixtureCatalog(
  foods: readonly CatalogFood[] = FIXTURE_FOODS,
  oldKeys: ReadonlyMap<string, string> = new Map(),
): CatalogStore {
  const db = new Database(':memory:');
  migrate(db, 'catalog');
  writeCatalog(db, foods);
  const prefixes = foods.map(food => food.food_key.split(':')[0] ?? '');
  writeSources(
    db,
    [...new Set(prefixes)].map(prefix => ({
      prefix,
      type: 'food_file',
      name: `Invented ${prefix}`,
      version: null,
      license: null,
      attribution: null,
      url: null,
      sha256: '0'.repeat(64),
    })),
  );
  writeOldKeys(db, oldKeys);
  return {
    current: () => db,
    reload: () => {},
    close: () => {
      db.close();
    },
  };
}
