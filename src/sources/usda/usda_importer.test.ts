import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterAll, describe, expect, it} from 'vitest';
import type {CatalogFood} from '../../core/contracts/catalog.ts';
import {UsdaImporter} from './usda_importer.ts';

const TEST_ROOT = fs.mkdtempSync(
  path.join(os.tmpdir(), 'crumb-usda-importer-'),
);
const FOOD_HEADER = [
  'fdc_id',
  'data_type',
  'description',
  'food_category_id',
  'publication_date',
];
const SR_LIST_HEADER = ['fdc_id', 'NDB_number'];
const FOUNDATION_LIST_HEADER = ['fdc_id', 'NDB_number', 'footnote'];
const NUTRIENT_HEADER = ['id', 'name', 'unit_name', 'nutrient_nbr', 'rank'];
const FOOD_NUTRIENT_HEADER = ['fdc_id', 'nutrient_id', 'amount'];
const PORTION_HEADER = [
  'id',
  'fdc_id',
  'seq_num',
  'amount',
  'measure_unit_id',
  'portion_description',
  'modifier',
  'gram_weight',
  'data_points',
  'footnote',
  'min_year_acquired',
];
const MEASURE_HEADER = ['id', 'name'];
const DEFAULT_UNITS = [
  ['1000', 'cup'],
  ['1001', 'tablespoon'],
  ['1002', 'teaspoon'],
  ['9999', 'undetermined'],
];
const FULL_NUTRIENTS = [
  ['1008', 'Energy', 'KCAL', '208', '0'],
  ['2048', 'Energy (Atwater Specific Factors)', 'KCAL', '958', '0'],
  ['2047', 'Energy (Atwater General Factors)', 'KCAL', '957', '0'],
  ['1062', 'Energy', 'kJ', '268', '0'],
  ['1003', 'Protein', 'G', '203', '0'],
  ['1004', 'Total lipid (fat)', 'G', '204', '0'],
  ['1005', 'Carbohydrate, by difference', 'G', '205', '0'],
  ['1079', 'Fiber, total dietary', 'G', '291', '0'],
  ['2000', 'Total Sugars', 'G', '269', '0'],
  ['1063', 'Sugars, Total NLEA', 'G', '269.3', '0'],
  ['1093', 'Sodium, Na', 'MG', '307', '0'],
  ['1087', 'Calcium, Ca', 'MG', '301', '0'],
  ['1089', 'Iron, Fe', 'MG', '303', '0'],
  ['1090', 'Magnesium, Mg', 'MG', '304', '0'],
  ['1095', 'Zinc, Zn', 'MG', '309', '0'],
  ['1092', 'Potassium, K', 'MG', '306', '0'],
  ['1253', 'Cholesterol', 'MG', '601', '0'],
  ['1258', 'Fatty acids, total saturated', 'G', '606', '0'],
  ['1106', 'Vitamin A, RAE', 'UG', '320', '0'],
  ['1162', 'Vitamin C, total ascorbic acid', 'MG', '401', '0'],
  ['1178', 'Vitamin B-12', 'UG', '418', '0'],
  ['1177', 'Folate, total', 'UG', '417', '0'],
  ['1114', 'Vitamin D (D2 + D3)', 'UG', '328', '0'],
  ['1018', 'Alcohol, ethyl', 'G', '221', '0'],
];

type CsvRows = readonly (readonly string[])[];

interface FoodFixture {
  readonly fdcId: string;
  readonly description: string;
  readonly ndb?: string;
  readonly date?: string;
}

interface DatasetOptions {
  readonly foods: readonly FoodFixture[];
  readonly extraFoods?: readonly FoodFixture[];
  readonly nutrients?: CsvRows;
  readonly foodNutrients?: CsvRows;
  readonly foodNutrientHeader?: readonly string[];
  readonly portions?: CsvRows;
  readonly measureUnits?: CsvRows;
}

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function writeCsv(
  filePath: string,
  header: readonly string[],
  rows: CsvRows,
): void {
  fs.mkdirSync(path.dirname(filePath), {recursive: true});
  const lines = [
    header.map(csvField).join(','),
    ...rows.map(row => row.map(csvField).join(',')),
  ];
  fs.writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
}

function tempDir(): string {
  fs.mkdirSync(TEST_ROOT, {recursive: true});
  return fs.mkdtempSync(path.join(TEST_ROOT, 'case-'));
}

function writeDataset(
  dir: string,
  kind: 'sr' | 'foundation',
  options: DatasetOptions,
): void {
  const allFoods = [...options.foods, ...(options.extraFoods ?? [])];
  const listName =
    kind === 'foundation' ? 'foundation_food.csv' : 'sr_legacy_food.csv';
  const listHeader =
    kind === 'foundation' ? FOUNDATION_LIST_HEADER : SR_LIST_HEADER;
  writeCsv(
    path.join(dir, listName),
    listHeader,
    options.foods.map(food => [
      food.fdcId,
      food.ndb ?? '',
      ...(kind === 'foundation' ? [''] : []),
    ]),
  );
  writeCsv(
    path.join(dir, 'food.csv'),
    FOOD_HEADER,
    allFoods.map(food => [
      food.fdcId,
      kind === 'foundation' ? 'foundation_food' : 'sr_legacy_food',
      food.description,
      '1',
      food.date ?? '2019-04-01',
    ]),
  );
  writeCsv(
    path.join(dir, 'nutrient.csv'),
    NUTRIENT_HEADER,
    options.nutrients ?? FULL_NUTRIENTS,
  );
  writeCsv(
    path.join(dir, 'food_nutrient.csv'),
    options.foodNutrientHeader ?? FOOD_NUTRIENT_HEADER,
    options.foodNutrients ?? [],
  );
  writeCsv(
    path.join(dir, 'food_portion.csv'),
    PORTION_HEADER,
    options.portions ?? [],
  );
  writeCsv(
    path.join(dir, 'measure_unit.csv'),
    MEASURE_HEADER,
    options.measureUnits ?? DEFAULT_UNITS,
  );
}

function nutrient(fdcId: string, nutrientId: string, amount: number): string[] {
  return [fdcId, nutrientId, String(amount)];
}

function portion(
  fdcId: string,
  amount: number,
  gramWeight: number,
  options: {modifier?: string; description?: string; unitId?: string} = {},
): string[] {
  return [
    '',
    fdcId,
    '',
    String(amount),
    options.unitId ?? '9999',
    options.description ?? '',
    options.modifier ?? '',
    String(gramWeight),
    '',
    '',
    '',
  ];
}

function byKey(foods: readonly CatalogFood[]): Map<string, CatalogFood> {
  return new Map(foods.map(food => [food.food_key, food]));
}

afterAll(() => {
  fs.rmSync(TEST_ROOT, {recursive: true, force: true});
});

describe('dataset selection and keys', () => {
  it('imports every SR list row and ignores unlisted food.csv rows', () => {
    const dir = tempDir();
    writeDataset(dir, 'sr', {
      foods: [
        {fdcId: '101', description: 'Broccoli, raw', ndb: '1'},
        {
          fdcId: '102',
          description: 'Chickpeas, cooked, boiled',
          ndb: '2',
        },
        {fdcId: '103', description: 'Oats, dry', ndb: '3'},
      ],
      extraFoods: [{fdcId: '104', description: 'Not In List'}],
    });
    const importer = new UsdaImporter({srLegacyDir: dir});
    const foods = [...importer.foods()];
    expect(foods.map(food => food.food_key)).toEqual([
      'usda:101',
      'usda:102',
      'usda:103',
    ]);
    expect(foods.map(food => food.name)).toEqual([
      'Broccoli, raw',
      'Chickpeas, cooked, boiled',
      'Oats, dry',
    ]);
    expect(importer.counts().sr_foods).toBe(3);
  });

  it('imports Foundation list ids only and keeps the newest row per NDB number', () => {
    const dir = tempDir();
    writeDataset(dir, 'foundation', {
      foods: [
        {
          fdcId: '202',
          description: 'Old chickpeas',
          ndb: '99',
          date: '2022-01-01',
        },
        {
          fdcId: '201',
          description: 'New chickpeas',
          ndb: '99',
          date: '2024-01-01',
        },
        {fdcId: '203', description: 'Lentils', ndb: '77', date: '2021-01-01'},
      ],
      extraFoods: [{fdcId: '204', description: 'Not Foundation'}],
      foodNutrients: [
        nutrient('202', '1008', 200),
        nutrient('201', '1008', 100),
        nutrient('203', '1008', 50),
        nutrient('204', '1008', 999),
      ],
    });
    const importer = new UsdaImporter({foundationDir: dir});
    const foods = [...importer.foods()];
    expect(foods.map(food => food.food_key)).toEqual(['usda:201', 'usda:203']);
    expect(foods.map(food => food.name)).toEqual(['New chickpeas', 'Lentils']);
    expect(foods[0]?.nutrients.kcal).toBe(100);
    expect(importer.counts().foundation_foods).toBe(2);
  });

  it('keeps both foods, with no doubt, when they share an NDB number', () => {
    const srDir = tempDir();
    const foundationDir = tempDir();
    writeDataset(srDir, 'sr', {
      foods: [
        {fdcId: '10', description: 'Broccoli, raw', ndb: '555'},
        {fdcId: '11', description: 'Carrot, raw', ndb: '777'},
      ],
    });
    writeDataset(foundationDir, 'foundation', {
      foods: [{fdcId: '20', description: 'Broccoli, raw', ndb: '555'}],
    });
    const importer = new UsdaImporter({
      srLegacyDir: srDir,
      foundationDir,
    });
    const foods = byKey([...importer.foods()]);
    const srShared = foods.get('usda:10');
    const foundation = foods.get('usda:20');
    expect(srShared?.flags).toEqual([]);
    expect(srShared?.blocked).toBe(false);
    expect(foundation?.blocked).toBe(false);
    expect(foundation?.flags).toEqual([]);
  });

  it('sets stable_id from the trimmed NDB number and leaves it out without one', () => {
    const srDir = tempDir();
    const foundationDir = tempDir();
    writeDataset(srDir, 'sr', {
      foods: [
        {fdcId: '101', description: 'Test Lentils', ndb: ' 11090 '},
        {fdcId: '102', description: 'Test Oats'},
      ],
    });
    writeDataset(foundationDir, 'foundation', {
      foods: [
        {fdcId: '201', description: 'Test Beans', ndb: '220'},
        {fdcId: '202', description: 'Test Peas'},
      ],
    });
    const foods = byKey([
      ...new UsdaImporter({
        srLegacyDir: srDir,
        foundationDir,
      }).foods(),
    ]);
    expect(foods.get('usda:101')?.stable_id).toBe('sr_legacy/11090');
    expect(foods.get('usda:201')?.stable_id).toBe('foundation/220');
    expect(Object.hasOwn(foods.get('usda:102') ?? {}, 'stable_id')).toBe(false);
    expect(Object.hasOwn(foods.get('usda:202') ?? {}, 'stable_id')).toBe(false);

    const noColumnDir = tempDir();
    writeDataset(noColumnDir, 'sr', {
      foods: [{fdcId: '301', description: 'Test Rice'}],
    });
    writeCsv(
      path.join(noColumnDir, 'sr_legacy_food.csv'),
      ['fdc_id'],
      [['301']],
    );
    const noColumn = [
      ...new UsdaImporter({srLegacyDir: noColumnDir}).foods(),
    ][0];
    expect(Object.hasOwn(noColumn ?? {}, 'stable_id')).toBe(false);
  });

  it('skips list rows that have been removed from food.csv', () => {
    const dir = tempDir();
    writeDataset(dir, 'sr', {
      foods: [{fdcId: '301', description: 'Present', ndb: '1'}],
    });
    writeCsv(path.join(dir, 'sr_legacy_food.csv'), SR_LIST_HEADER, [
      ['301', '1'],
      ['302', '2'],
    ]);
    const importer = new UsdaImporter({srLegacyDir: dir});
    expect([...importer.foods()].map(food => food.food_key)).toEqual([
      'usda:301',
    ]);
  });
});

describe('names, aliases and brand', () => {
  it('keeps the description intact and adds only simple natural aliases', () => {
    const dir = tempDir();
    writeDataset(dir, 'sr', {
      foods: [
        {fdcId: '1', description: 'Broccoli, raw', ndb: '1'},
        {fdcId: '2', description: 'Oats, dry', ndb: '2'},
        {fdcId: '3', description: 'Chickpeas, cooked, boiled', ndb: '3'},
        {
          fdcId: '4',
          description: 'Tofu, firm, prepared with calcium sulfate (nigari)',
          ndb: '4',
        },
        {
          fdcId: '5',
          description:
            'Pillsbury, Cinnamon Rolls with Icing, refrigerated dough',
          ndb: '5',
        },
      ],
    });
    const foods = byKey([...new UsdaImporter({srLegacyDir: dir}).foods()]);
    expect(foods.get('usda:1')?.name).toBe('Broccoli, raw');
    expect(foods.get('usda:1')?.aliases).toEqual(['raw broccoli']);
    expect(foods.get('usda:2')?.name).toBe('Oats, dry');
    expect(foods.get('usda:2')?.aliases).toEqual(['dry oats']);
    expect(foods.get('usda:3')?.name).toBe('Chickpeas, cooked, boiled');
    expect(foods.get('usda:3')?.aliases).toEqual([]);
    expect(foods.get('usda:4')?.name).toContain('prepared with calcium');
    expect(foods.get('usda:4')?.aliases).toEqual([]);
    expect(foods.get('usda:5')?.aliases).toEqual([]);
  });

  it('sets brand only for clear upper-case SR company rows', () => {
    const srDir = tempDir();
    const foundationDir = tempDir();
    writeDataset(srDir, 'sr', {
      foods: [
        {
          fdcId: '1',
          description: 'ACME FOODS, Test Crackers, dry',
          ndb: '1',
        },
        {
          fdcId: '2',
          description: 'Kraft Foods, Test Crackers',
          ndb: '2',
        },
        {fdcId: '3', description: 'Broccoli, raw', ndb: '3'},
      ],
    });
    writeDataset(foundationDir, 'foundation', {
      foods: [{fdcId: '4', description: 'ACME FOODS, Test Crackers'}],
    });
    const foods = byKey([
      ...new UsdaImporter({
        srLegacyDir: srDir,
        foundationDir,
      }).foods(),
    ]);
    expect(foods.get('usda:1')?.brand).toBe('ACME FOODS');
    expect(foods.get('usda:1')?.name).toBe('ACME FOODS, Test Crackers, dry');
    expect(foods.get('usda:1')?.aliases).toEqual([]);
    expect(foods.get('usda:2')?.brand).toBeNull();
    expect(foods.get('usda:3')?.brand).toBeNull();
    expect(foods.get('usda:4')?.brand).toBeNull();
  });
});

describe('nutrients', () => {
  it('uses the kcal priority and never treats kJ as kcal', () => {
    const dir = tempDir();
    writeDataset(dir, 'sr', {
      foods: [
        {fdcId: '1', description: 'A', ndb: '1'},
        {fdcId: '2', description: 'B', ndb: '2'},
        {fdcId: '3', description: 'C', ndb: '3'},
        {fdcId: '4', description: 'D', ndb: '4'},
      ],
      foodNutrients: [
        nutrient('1', '1008', 50),
        nutrient('1', '2048', 60),
        nutrient('1', '2047', 70),
        nutrient('1', '1062', 999),
        nutrient('2', '2048', 60),
        nutrient('2', '2047', 70),
        nutrient('2', '1062', 999),
        nutrient('3', '2047', 70),
        nutrient('3', '1062', 999),
        nutrient('4', '1062', 999),
      ],
    });
    const foods = byKey([...new UsdaImporter({srLegacyDir: dir}).foods()]);
    expect(foods.get('usda:1')?.nutrients.kcal).toBe(50);
    expect(foods.get('usda:2')?.nutrients.kcal).toBe(60);
    expect(foods.get('usda:3')?.nutrients.kcal).toBe(70);
    expect(foods.get('usda:4')?.nutrients.kcal).toBeNull();
  });

  it('falls back from sugar 2000 to 1063 and keeps a stated zero', () => {
    const dir = tempDir();
    writeDataset(dir, 'sr', {
      foods: [
        {fdcId: '1', description: 'A', ndb: '1'},
        {fdcId: '2', description: 'B', ndb: '2'},
        {fdcId: '3', description: 'C', ndb: '3'},
        {fdcId: '4', description: 'D', ndb: '4'},
      ],
      foodNutrients: [
        nutrient('1', '2000', 5),
        nutrient('1', '1063', 9),
        nutrient('1', '1003', 0),
        nutrient('2', '1063', 9),
        nutrient('3', '2000', 0),
        nutrient('3', '1063', 9),
      ],
    });
    const foods = byKey([...new UsdaImporter({srLegacyDir: dir}).foods()]);
    expect(foods.get('usda:1')?.nutrients.sugar_g).toBe(5);
    expect(foods.get('usda:1')?.nutrients.protein_g).toBe(0);
    expect(foods.get('usda:1')?.nutrients.fat_g).toBeNull();
    expect(foods.get('usda:2')?.nutrients.sugar_g).toBe(9);
    expect(foods.get('usda:3')?.nutrients.sugar_g).toBe(0);
    expect(foods.get('usda:4')?.nutrients.sugar_g).toBeNull();
  });

  it('maps the requested micros and omits missing values', () => {
    const dir = tempDir();
    writeDataset(dir, 'sr', {
      foods: [
        {fdcId: '1', description: 'All micros', ndb: '1'},
        {fdcId: '2', description: 'No micros', ndb: '2'},
        {fdcId: '3', description: 'Zero calcium', ndb: '3'},
      ],
      foodNutrients: [
        nutrient('1', '1087', 1),
        nutrient('1', '1089', 2),
        nutrient('1', '1090', 3),
        nutrient('1', '1095', 4),
        nutrient('1', '1092', 5),
        nutrient('1', '1253', 6),
        nutrient('1', '1258', 7),
        nutrient('1', '1106', 8),
        nutrient('1', '1162', 9),
        nutrient('1', '1178', 10),
        nutrient('1', '1177', 11),
        nutrient('1', '1114', 12),
        nutrient('3', '1087', 0),
      ],
    });
    const foods = byKey([...new UsdaImporter({srLegacyDir: dir}).foods()]);
    expect(foods.get('usda:1')?.nutrients.micros).toEqual({
      calcium_mg: 1,
      iron_mg: 2,
      magnesium_mg: 3,
      zinc_mg: 4,
      potassium_mg: 5,
      cholesterol_mg: 6,
      saturated_fat_g: 7,
      vitamin_a_ug: 8,
      vitamin_c_mg: 9,
      vitamin_b12_ug: 10,
      folate_ug: 11,
      vitamin_d_ug: 12,
    });
    expect(foods.get('usda:2')?.nutrients.micros).toEqual({});
    expect(foods.get('usda:2')?.nutrients.kcal).toBeNull();
    expect(foods.get('usda:3')?.nutrients.micros).toEqual({
      calcium_mg: 0,
    });
  });

  it('checks nutrient.csv units and falls back when a unit is wrong', () => {
    const dir = tempDir();
    writeDataset(dir, 'sr', {
      foods: [{fdcId: '1', description: 'A', ndb: '1'}],
      nutrients: [
        ['1008', 'Energy', 'kJ', '208', '0'],
        ['2048', 'Energy (Atwater Specific Factors)', 'KCAL', '958', '0'],
        ['1003', 'Protein', 'MG', '203', '0'],
        ['1004', 'Total lipid (fat)', 'G', '204', '0'],
      ],
      foodNutrients: [
        nutrient('1', '1008', 500),
        nutrient('1', '2048', 100),
        nutrient('1', '1003', 20),
        nutrient('1', '1004', 5),
      ],
    });
    const food = [...new UsdaImporter({srLegacyDir: dir}).foods()][0];
    expect(food?.nutrients.kcal).toBe(100);
    expect(food?.nutrients.protein_g).toBeNull();
    expect(food?.nutrients.fat_g).toBe(5);
  });

  it('accepts nutrient_nbr identifiers in older food_nutrient files', () => {
    const dir = tempDir();
    writeDataset(dir, 'sr', {
      foods: [{fdcId: '1', description: 'A', ndb: '1'}],
      foodNutrientHeader: ['fdc_id', 'nutrient_nbr', 'amount'],
      foodNutrients: [
        ['1', '208', '42'],
        ['1', '203', '3'],
      ],
    });
    const food = [...new UsdaImporter({srLegacyDir: dir}).foods()][0];
    expect(food?.nutrients.kcal).toBe(42);
    expect(food?.nutrients.protein_g).toBe(3);
  });

  it('resolves an older nutrient.csv whose id is the legacy nutrient_nbr', () => {
    const dir = tempDir();
    writeDataset(dir, 'sr', {
      foods: [{fdcId: '1', description: 'A', ndb: '1'}],
      nutrients: [
        ['208', 'Energy', 'KCAL', '', '0'],
        ['203', 'Protein', 'G', '', '0'],
      ],
      foodNutrients: [nutrient('1', '208', 44), nutrient('1', '203', 4)],
    });
    const food = [...new UsdaImporter({srLegacyDir: dir}).foods()][0];
    expect(food?.nutrients.kcal).toBe(44);
    expect(food?.nutrients.protein_g).toBe(4);
  });
});

describe('kcal_macros_disagree', () => {
  it('flags only when both the 25 percent and 30 kcal gaps are exceeded', () => {
    const dir = tempDir();
    writeDataset(dir, 'sr', {
      foods: [
        {fdcId: '1', description: 'Flag', ndb: '1'},
        {fdcId: '2', description: 'Within 25 percent', ndb: '2'},
        {fdcId: '3', description: 'Small gap', ndb: '3'},
        {fdcId: '4', description: 'With alcohol', ndb: '4'},
        {fdcId: '5', description: 'Much fibre', ndb: '5'},
        {fdcId: '6', description: 'Little fibre', ndb: '6'},
        {fdcId: '7', description: 'Missing fat', ndb: '7'},
      ],
      foodNutrients: [
        nutrient('1', '1008', 400),
        nutrient('1', '1003', 10),
        nutrient('1', '1005', 10),
        nutrient('1', '1004', 10),
        nutrient('2', '1008', 400),
        nutrient('2', '1003', 20),
        nutrient('2', '1005', 20),
        nutrient('2', '1004', 20),
        nutrient('3', '1008', 100),
        nutrient('3', '1003', 7),
        nutrient('3', '1005', 7),
        nutrient('3', '1004', 7),
        nutrient('4', '1008', 400),
        nutrient('4', '1003', 10),
        nutrient('4', '1005', 10),
        nutrient('4', '1004', 10),
        nutrient('4', '1018', 10),
        nutrient('5', '1008', 400),
        nutrient('5', '1003', 10),
        nutrient('5', '1005', 10),
        nutrient('5', '1004', 10),
        nutrient('5', '1079', 20),
        nutrient('6', '1008', 400),
        nutrient('6', '1003', 10),
        nutrient('6', '1005', 10),
        nutrient('6', '1004', 10),
        nutrient('6', '1079', 5),
        nutrient('7', '1008', 400),
        nutrient('7', '1003', 10),
        nutrient('7', '1005', 10),
      ],
    });
    const foods = byKey([...new UsdaImporter({srLegacyDir: dir}).foods()]);
    expect(foods.get('usda:1')?.flags).toEqual(['kcal_macros_disagree']);
    expect(foods.get('usda:2')?.flags).toEqual([]);
    expect(foods.get('usda:3')?.flags).toEqual([]);
    expect(foods.get('usda:4')?.flags).toEqual([]);
    expect(foods.get('usda:5')?.flags).toEqual([]);
    expect(foods.get('usda:6')?.flags).toEqual(['kcal_macros_disagree']);
    expect(foods.get('usda:7')?.flags).toEqual([]);
  });
});

describe('serving weights', () => {
  it('chooses a meaningful unit, divides by amount, and drops bad or duplicate rows', () => {
    const dir = tempDir();
    writeDataset(dir, 'sr', {
      foods: [
        {fdcId: '1', description: 'Portioned', ndb: '1'},
        {fdcId: '2', description: 'No portions', ndb: '2'},
      ],
      portions: [
        portion('1', 1, 30, {
          modifier: 'slice',
          description: 'ignored',
          unitId: '1000',
        }),
        portion('1', 2, 60, {description: '1 wedge', unitId: '1000'}),
        portion('1', 1, 100, {
          modifier: 'Quantity not specified',
          description: 'undetermined',
          unitId: '1000',
        }),
        portion('1', 2, 30, {modifier: '2 tbsp'}),
        portion('1', 1, 91, {modifier: 'cup'}),
        portion('1', 1, 91, {modifier: 'cup'}),
        portion('1', 1, 0, {modifier: 'zero'}),
        portion('1', 1, -5, {modifier: 'negative'}),
        portion('1', 0, 100, {modifier: 'zero amount'}),
        portion('1', 1, 50, {
          modifier: 'undetermined',
          description: '',
          unitId: '9999',
        }),
        portion('1', 0.5, 25, {modifier: 'piece'}),
        portion('999', 0, 0, {modifier: 'ignored food'}),
      ],
    });
    const importer = new UsdaImporter({srLegacyDir: dir});
    const foods = byKey([...importer.foods()]);
    expect(foods.get('usda:1')?.serving_weights).toEqual([
      {unit: 'slice', grams: 30},
      {unit: 'wedge', grams: 30},
      {unit: 'cup', grams: 100},
      {unit: 'tbsp', grams: 15},
      {unit: 'cup', grams: 91},
      {unit: 'piece', grams: 50},
    ]);
    expect(foods.get('usda:2')?.serving_weights).toEqual([]);
    expect(importer.counts().sr_with_weights).toBe(1);
    expect(importer.counts().dropped_weights).toBe(5);
  });
});

describe('counts', () => {
  it('reports foods, foods with weights, foods without kcal and dropped weights per dataset', () => {
    const srDir = tempDir();
    const foundationDir = tempDir();
    writeDataset(srDir, 'sr', {
      foods: [
        {fdcId: '1', description: 'SR one', ndb: '1'},
        {fdcId: '2', description: 'SR two', ndb: '2'},
        {fdcId: '3', description: 'SR three', ndb: '3'},
      ],
      foodNutrients: [nutrient('1', '1008', 100), nutrient('3', '1008', 50)],
      portions: [
        portion('1', 1, 100, {modifier: 'cup'}),
        portion('2', 1, 20, {modifier: 'slice'}),
        portion('3', 1, 0, {modifier: 'bad'}),
      ],
    });
    writeDataset(foundationDir, 'foundation', {
      foods: [
        {fdcId: '10', description: 'FD one', ndb: '10'},
        {fdcId: '11', description: 'FD two', ndb: '11'},
      ],
      foodNutrients: [nutrient('10', '1008', 80)],
      portions: [portion('11', 1, 30, {description: 'serving'})],
    });
    const importer = new UsdaImporter({
      srLegacyDir: srDir,
      foundationDir,
    });
    expect(importer.counts()).toEqual({
      sr_foods: 0,
      sr_with_weights: 0,
      sr_no_kcal: 0,
      foundation_foods: 0,
      foundation_with_weights: 0,
      foundation_no_kcal: 0,
      dropped_weights: 0,
    });
    const foods = [...importer.foods()];
    expect(foods).toHaveLength(5);
    expect(importer.counts()).toEqual({
      sr_foods: 3,
      sr_with_weights: 2,
      sr_no_kcal: 1,
      foundation_foods: 2,
      foundation_with_weights: 1,
      foundation_no_kcal: 1,
      dropped_weights: 1,
    });
  });
});

describe('errors', () => {
  it('throws when the dataset directory or its list file is missing', () => {
    const importer = new UsdaImporter({
      srLegacyDir: path.join(TEST_ROOT, 'missing-dataset'),
    });
    expect(() => [...importer.foods()]).toThrow(/Cannot open CSV file/);
  });

  it('throws when a required food.csv column is missing', () => {
    const dir = tempDir();
    writeCsv(path.join(dir, 'sr_legacy_food.csv'), SR_LIST_HEADER, [
      ['1', '1'],
    ]);
    writeCsv(
      path.join(dir, 'food.csv'),
      ['fdc_id', 'data_type'],
      [['1', 'sr_legacy_food']],
    );
    const importer = new UsdaImporter({srLegacyDir: dir});
    expect(() => [...importer.foods()]).toThrow(/missing column "description"/);
  });

  it('throws on an unclosed quoted field while reading the list', () => {
    const dir = tempDir();
    writeCsv(path.join(dir, 'food_portion.csv'), PORTION_HEADER, []);
    fs.mkdirSync(dir, {recursive: true});
    fs.writeFileSync(
      path.join(dir, 'sr_legacy_food.csv'),
      '"fdc_id","NDB_number"\n"1","2\n',
      'utf8',
    );
    const importer = new UsdaImporter({srLegacyDir: dir});
    expect(() => [...importer.foods()]).toThrow(/Unclosed quoted field/);
  });

  it('throws when nutrient.csv has no identifier column', () => {
    const dir = tempDir();
    writeCsv(path.join(dir, 'sr_legacy_food.csv'), SR_LIST_HEADER, [
      ['1', '1'],
    ]);
    writeCsv(path.join(dir, 'food.csv'), FOOD_HEADER, [
      ['1', 'sr_legacy_food', 'Food', '1', '2019-04-01'],
    ]);
    writeCsv(path.join(dir, 'food_portion.csv'), PORTION_HEADER, []);
    writeCsv(path.join(dir, 'nutrient.csv'), ['unit_name'], [['KCAL']]);
    const importer = new UsdaImporter({srLegacyDir: dir});
    expect(() => [...importer.foods()]).toThrow(
      /missing column "id" or "nutrient_nbr"/,
    );
  });
});

describe('input files', () => {
  it('lists only the files that the importer reads', () => {
    const srDir = tempDir();
    const foundationDir = tempDir();
    writeDataset(srDir, 'sr', {
      foods: [{fdcId: '1', description: 'Test Food', ndb: '1'}],
    });
    writeDataset(foundationDir, 'foundation', {
      foods: [{fdcId: '2', description: 'Test Food', ndb: '2'}],
    });
    fs.writeFileSync(path.join(srDir, 'notes.csv'), 'x\n', 'utf8');

    const importer = new UsdaImporter({srLegacyDir: srDir, foundationDir});
    const files = importer.inputFiles();
    expect(files.map(file => file.name)).toEqual([
      'sr_legacy/sr_legacy_food.csv',
      'sr_legacy/food.csv',
      'sr_legacy/food_nutrient.csv',
      'sr_legacy/food_portion.csv',
      'sr_legacy/measure_unit.csv',
      'sr_legacy/nutrient.csv',
      'foundation/foundation_food.csv',
      'foundation/food.csv',
      'foundation/food_nutrient.csv',
      'foundation/food_portion.csv',
      'foundation/measure_unit.csv',
      'foundation/nutrient.csv',
    ]);
    for (const file of files) expect(fs.existsSync(file.path)).toBe(true);
    expect(files.some(file => file.name.endsWith('notes.csv'))).toBe(false);

    fs.rmSync(path.join(srDir, 'measure_unit.csv'));
    const after = importer.inputFiles().map(file => file.name);
    expect(after).not.toContain('sr_legacy/measure_unit.csv');
    expect(after).toContain('foundation/measure_unit.csv');
  });
});
