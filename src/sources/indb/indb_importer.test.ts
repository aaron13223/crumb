import fs from 'node:fs';
import path from 'node:path';
import {afterAll, describe, expect, it} from 'vitest';
import {IndbImporter} from './indb_importer.ts';

const TEST_ROOT = fs.mkdtempSync(
  path.join(import.meta.dirname, '.indb-test-data-'),
);

afterAll(() => {
  fs.rmSync(TEST_ROOT, {recursive: true, force: true});
});

const NUTRIENT_COLUMNS = [
  'energy_kj',
  'energy_kcal',
  'carb_g',
  'protein_g',
  'fat_g',
  'freesugar_g',
  'fibre_g',
  'sfa_mg',
  'mufa_mg',
  'pufa_mg',
  'cholesterol_mg',
  'calcium_mg',
  'phosphorus_mg',
  'magnesium_mg',
  'sodium_mg',
  'potassium_mg',
  'iron_mg',
  'copper_mg',
  'selenium_ug',
  'chromium_mg',
  'manganese_mg',
  'molybdenum_mg',
  'zinc_mg',
  'vita_ug',
  'vite_mg',
  'vitd2_ug',
  'vitd3_ug',
  'vitk1_ug',
  'vitk2_ug',
  'folate_ug',
  'vitb1_mg',
  'vitb2_mg',
  'vitb3_mg',
  'vitb5_mg',
  'vitb6_mg',
  'vitb7_ug',
  'vitb9_ug',
  'vitc_mg',
  'carotenoids_ug',
] as const;

const HEADER = [
  'food_code',
  'food_name',
  'primarysource',
  ...NUTRIENT_COLUMNS,
  'servings_unit',
  ...NUTRIENT_COLUMNS.map(column => `unit_serving_${column}`),
];

type CellValue = string | number;

interface RowOptions {
  readonly code?: string;
  readonly name?: string;
  readonly unit?: string;
  readonly values?: Readonly<Record<string, CellValue>>;
  readonly serving?: Readonly<Record<string, CellValue>>;
}

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function writeTable(
  filePath: string,
  rows: readonly (readonly string[])[],
  header: readonly string[] = HEADER,
): void {
  const lines = [
    header.map(csvField).join(','),
    ...rows.map(row => row.map(csvField).join(',')),
  ];
  fs.writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
}

function makeRow(options: RowOptions = {}): string[] {
  const nutrients = (
    prefix: string,
    values?: Readonly<Record<string, CellValue>>,
  ) =>
    NUTRIENT_COLUMNS.map(column => {
      const value = values?.[column];
      return value === undefined ? '0' : String(value);
    });
  return [
    options.code ?? '',
    options.name ?? '',
    'invented',
    ...nutrients('', options.values),
    options.unit ?? 'serving',
    ...nutrients('unit_serving_', options.serving),
  ];
}

function newCaseDir(): string {
  return fs.mkdtempSync(path.join(TEST_ROOT, 'case-'));
}

function importRows(
  rows: readonly (readonly string[])[],
  header: readonly string[] = HEADER,
): {
  importer: IndbImporter;
  foods: ReturnType<IndbImporter['foods']> extends Iterable<infer T>
    ? T[]
    : never;
} {
  const dir = newCaseDir();
  const file = path.join(dir, 'indb.csv');
  writeTable(file, rows, header);
  const importer = new IndbImporter(file);
  return {importer, foods: [...importer.foods()]};
}

describe('keys, rows and columns', () => {
  it('sets fixed fields and a lower-case key', () => {
    const {foods} = importRows([
      makeRow({
        code: 'AbC01',
        name: 'Test soup',
        values: {energy_kcal: 120, protein_g: 5, carb_g: 20, fat_g: 4},
      }),
    ]);
    expect(foods).toHaveLength(1);
    const food = foods[0];
    expect(food?.food_key).toBe('indb:abc01');
    expect(food?.name).toBe('Test soup');
    expect(food?.aliases).toEqual([]);
    expect(food?.brand).toBeNull();
    expect(food?.rank).toBeNull();
    expect(food?.blocked).toBe(false);
    expect(food?.flags).toEqual([]);
    expect(food?.nutrients.kcal).toBe(120);
  });

  it('skips rows with no code or no name and counts them', () => {
    const {importer, foods} = importRows([
      makeRow({code: 'OK1', name: 'Test soup'}),
      makeRow({code: '', name: 'No code'}),
      makeRow({code: 'NONAME', name: ''}),
      makeRow({code: '   ', name: '   '}),
    ]);
    expect(foods).toHaveLength(1);
    expect(importer.counts().skipped).toBe(3);
    expect(importer.counts().foods).toBe(1);
  });

  it('throws on a repeated code', () => {
    const dir = newCaseDir();
    const file = path.join(dir, 'indb.csv');
    writeTable(file, [
      makeRow({code: 'DUP1', name: 'First food'}),
      makeRow({code: 'DUP1', name: 'Second food'}),
    ]);
    const importer = new IndbImporter(file);
    expect(() => [...importer.foods()]).toThrow(/DUP1/);
  });

  it('throws when codes differ only by case', () => {
    const dir = newCaseDir();
    const file = path.join(dir, 'indb.csv');
    writeTable(file, [
      makeRow({code: 'Dup2', name: 'First food'}),
      makeRow({code: 'DUP2', name: 'Second food'}),
    ]);
    expect(() => [...new IndbImporter(file).foods()]).toThrow(/DUP2/);
  });

  it.each([
    'food_code',
    'food_name',
    'energy_kcal',
    'sodium_mg',
    'servings_unit',
    'unit_serving_protein_g',
  ])('throws when column %s is missing', column => {
    const dir = newCaseDir();
    const file = path.join(dir, 'indb.csv');
    const header = HEADER.filter(name => name !== column);
    writeTable(file, [], header);
    expect(() => [...new IndbImporter(file).foods()]).toThrow(
      new RegExp(`missing column "${column}"`),
    );
  });
});

describe('names and aliases', () => {
  it('keeps description parentheses in the main name', () => {
    const examples = [
      'Test soup (toasted)',
      'Test soup (salted)',
      'Test soup (with fresh juices)',
      'Test soup (Indian style)',
      'Test soup (steamed)',
    ];
    const rows = examples.map((name, index) =>
      makeRow({code: `KEEP${index}`, name}),
    );
    const {importer, foods} = importRows(rows);
    expect(foods.map(food => food.name)).toEqual(examples);
    expect(foods.every(food => food.aliases.length === 0)).toBe(true);
    expect(importer.counts().names_divided).toBe(0);
  });

  it('splits a second name and keeps a description in the main name', () => {
    const {foods} = importRows([
      makeRow({
        code: 'SPLIT1',
        name: 'Leaf soup (toasted) (Chai leaf soup)',
      }),
    ]);
    expect(foods[0]?.name).toBe('Leaf soup (toasted)');
    expect(foods[0]?.aliases).toEqual(['Chai leaf soup']);
  });

  it('handles nested parentheses in an alias', () => {
    const {foods} = importRows([
      makeRow({
        code: 'NEST1',
        name: 'Leaf soup (toasted) (Chai leaf soup (toasted))',
      }),
    ]);
    expect(foods[0]?.name).toBe('Leaf soup (toasted)');
    expect(foods[0]?.aliases).toEqual(['Chai leaf soup (toasted)']);
  });

  it('handles two description groups inside an alias group', () => {
    const {foods} = importRows([
      makeRow({
        code: 'NEST2',
        name: 'Rolls (dry) ((Alpha rolls) (dry))',
      }),
    ]);
    expect(foods[0]?.name).toBe('Rolls (dry)');
    expect(foods[0]?.aliases).toEqual(['Alpha rolls (dry)']);
  });

  it('keeps a curry name and splits an alias that ends in curry', () => {
    const {foods} = importRows([
      makeRow({code: 'CURRY1', name: 'Rolls (curry)'}),
      makeRow({code: 'CURRY2', name: 'Rolls (Alpha curry)'}),
      makeRow({code: 'CURRY3', name: 'Cake (dhokla)'}),
    ]);
    expect(foods[0]?.name).toBe('Rolls (curry)');
    expect(foods[0]?.aliases).toEqual([]);
    expect(foods[1]?.name).toBe('Rolls');
    expect(foods[1]?.aliases).toEqual(['Alpha curry']);
    expect(foods[2]?.name).toBe('Cake');
    expect(foods[2]?.aliases).toEqual(['dhokla']);
  });

  it('divides aliases at a slash and builds a full phrase for each part', () => {
    const {foods} = importRows([
      makeRow({code: 'SLASH1', name: 'Seed drink (Alpha/Beta ka pani)'}),
      makeRow({code: 'SLASH2', name: 'Grain porridge (Alpha/Beta daliya)'}),
      makeRow({code: 'SLASH3', name: 'Root bread (Alpha beta/Gamma)'}),
      makeRow({code: 'SLASH4', name: 'Flakes (Alpha/Beta)'}),
      makeRow({code: 'SLASH5', name: 'Dish (Alpha beta/Gamma delta)'}),
    ]);
    expect(foods[0]?.aliases).toEqual(['Alpha ka pani', 'Beta ka pani']);
    expect(foods[1]?.aliases).toEqual(['Alpha daliya', 'Beta daliya']);
    expect(foods[2]?.aliases).toEqual(['Alpha beta', 'Alpha Gamma']);
    expect(foods[3]?.aliases).toEqual(['Alpha', 'Beta']);
    expect(foods[4]?.aliases).toEqual(['Alpha beta', 'Gamma delta']);
  });

  it('divides aliases at a semicolon and at the commas of a list', () => {
    const foods = importRows([
      makeRow({code: 'LIST1', name: 'Sour rice (Alpha, Beta bhat, Gamma)'}),
      makeRow({code: 'LIST2', name: 'Pea mix (Alpha, beta aur gamma mix)'}),
      makeRow({code: 'LIST3', name: 'Beans (Alpha aur beta; Gamma)'}),
    ]).foods;
    expect(foods[0]?.aliases).toEqual(['Alpha', 'Beta bhat', 'Gamma']);
    expect(foods[1]?.aliases).toEqual(['Alpha, beta aur gamma mix']);
    expect(foods[2]?.aliases).toEqual(['Alpha aur beta', 'Gamma']);
  });

  it('rejects a code that cannot be a food key', () => {
    expect(() => importRows([makeRow({code: 'A-1', name: 'Dish'})])).toThrow(
      /A-1/,
    );
  });

  it('does not divide a slash in the main name', () => {
    const {foods} = importRows([
      makeRow({code: 'MAIN1', name: 'Root/Beta bread (Alpha bread)'}),
    ]);
    expect(foods[0]?.name).toBe('Root/Beta bread');
    expect(foods[0]?.aliases).toEqual(['Alpha bread']);
  });

  it('does not repeat the main name as an alias', () => {
    const {importer, foods} = importRows([
      makeRow({code: 'SAME1', name: 'Leaf soup (Leaf soup)'}),
    ]);
    expect(foods[0]?.name).toBe('Leaf soup');
    expect(foods[0]?.aliases).toEqual([]);
    expect(importer.counts().names_divided).toBe(0);
  });

  it('counts the names that it divided', () => {
    const {importer} = importRows([
      makeRow({code: 'COUNT1', name: 'Leaf soup (Chai leaf soup)'}),
      makeRow({code: 'COUNT2', name: 'Root bread (toasted)'}),
      makeRow({code: 'COUNT3', name: 'Seed drink (Alpha/Beta)'}),
    ]);
    expect(importer.counts().names_divided).toBe(2);
  });
});

describe('nutrients', () => {
  it('maps all source nutrients to catalog fields and micros', () => {
    const {foods} = importRows([
      makeRow({
        code: 'NUT1',
        name: 'Full nutrient food',
        values: {
          energy_kj: 500,
          energy_kcal: 120,
          carb_g: 20,
          protein_g: 5,
          fat_g: 4,
          freesugar_g: 7,
          fibre_g: 3,
          sfa_mg: 1000,
          mufa_mg: 2000,
          pufa_mg: 3000,
          cholesterol_mg: 10,
          calcium_mg: 100,
          phosphorus_mg: 200,
          magnesium_mg: 30,
          sodium_mg: 400,
          potassium_mg: 500,
          iron_mg: 2,
          copper_mg: 0.5,
          selenium_ug: 5,
          chromium_mg: 0.1,
          manganese_mg: 0.6,
          molybdenum_mg: 0.2,
          zinc_mg: 1.5,
          vita_ug: 50,
          vite_mg: 4,
          vitd2_ug: 1.5,
          vitd3_ug: 2.5,
          vitk1_ug: 10,
          vitk2_ug: 2,
          folate_ug: 30,
          vitb1_mg: 0.2,
          vitb2_mg: 0.3,
          vitb3_mg: 1.4,
          vitb5_mg: 0.5,
          vitb6_mg: 0.4,
          vitb7_ug: 6,
          vitb9_ug: 30,
          vitc_mg: 9,
          carotenoids_ug: 70,
        },
      }),
    ]);
    const nutrients = foods[0]?.nutrients;
    expect(nutrients).toBeDefined();
    expect(nutrients?.kcal).toBe(120);
    expect(nutrients?.protein_g).toBe(5);
    expect(nutrients?.carbs_g).toBe(20);
    expect(nutrients?.fat_g).toBe(4);
    expect(nutrients?.fibre_g).toBe(3);
    expect(nutrients?.sugar_g).toBeNull();
    expect(nutrients?.sodium_mg).toBe(400);
    expect(nutrients?.micros).toEqual({
      free_sugar_g: 7,
      saturated_fat_g: 1,
      monounsaturated_fat_g: 2,
      polyunsaturated_fat_g: 3,
      cholesterol_mg: 10,
      calcium_mg: 100,
      phosphorus_mg: 200,
      magnesium_mg: 30,
      potassium_mg: 500,
      iron_mg: 2,
      copper_mg: 0.5,
      selenium_ug: 5,
      chromium_mg: 0.1,
      manganese_mg: 0.6,
      molybdenum_mg: 0.2,
      zinc_mg: 1.5,
      vitamin_a_ug: 50,
      vitamin_e_mg: 4,
      vitamin_k1_ug: 10,
      vitamin_k2_ug: 2,
      folate_ug: 30,
      vitamin_b1_mg: 0.2,
      vitamin_b2_mg: 0.3,
      vitamin_b3_mg: 1.4,
      vitamin_b5_mg: 0.5,
      vitamin_b6_mg: 0.4,
      vitamin_b7_ug: 6,
      vitamin_c_mg: 9,
      carotenoids_ug: 70,
      vitamin_d_ug: 4,
    });
    expect(nutrients?.micros).not.toHaveProperty('energy_kj');
    expect(nutrients?.micros).not.toHaveProperty('vitb9_ug');
    expect(nutrients?.micros).not.toHaveProperty('vitamin_d2_ug');
  });

  it('keeps zero macros and treats zero sodium and micros as unknown', () => {
    const {foods} = importRows([
      makeRow({
        code: 'ZERO1',
        name: 'Zero food',
        values: {
          energy_kcal: 0,
          protein_g: 0,
          carb_g: 0,
          fat_g: 0,
          fibre_g: 0,
          sodium_mg: 0,
          calcium_mg: 0,
          freesugar_g: 0,
          sfa_mg: 0,
        },
      }),
    ]);
    const nutrients = foods[0]?.nutrients;
    expect(nutrients?.kcal).toBe(0);
    expect(nutrients?.protein_g).toBe(0);
    expect(nutrients?.carbs_g).toBe(0);
    expect(nutrients?.fat_g).toBe(0);
    expect(nutrients?.fibre_g).toBe(0);
    expect(nutrients?.sugar_g).toBeNull();
    expect(nutrients?.sodium_mg).toBeNull();
    expect(nutrients?.micros).toEqual({});
  });

  it('treats empty and non-numeric cells as null', () => {
    const {foods} = importRows([
      makeRow({
        code: 'EMPTY1',
        name: 'Empty food',
        values: {
          energy_kcal: '',
          protein_g: 'n/a',
          carb_g: ' ',
          fat_g: 2,
          fibre_g: '',
          sodium_mg: 'unknown',
          calcium_mg: '',
        },
      }),
    ]);
    const nutrients = foods[0]?.nutrients;
    expect(nutrients?.kcal).toBeNull();
    expect(nutrients?.protein_g).toBeNull();
    expect(nutrients?.carbs_g).toBeNull();
    expect(nutrients?.fat_g).toBe(2);
    expect(nutrients?.fibre_g).toBeNull();
    expect(nutrients?.sodium_mg).toBeNull();
    expect(nutrients?.micros).toEqual({});
  });

  it('adds vitamin D2 and D3 and ignores a zero part', () => {
    const {foods} = importRows([
      makeRow({
        code: 'VITD1',
        name: 'D2 food',
        values: {vitd2_ug: 2, vitd3_ug: 0},
      }),
      makeRow({
        code: 'VITD2',
        name: 'D3 food',
        values: {vitd2_ug: 0, vitd3_ug: 3},
      }),
      makeRow({
        code: 'VITD3',
        name: 'No D food',
        values: {vitd2_ug: 0, vitd3_ug: 0},
      }),
    ]);
    expect(foods[0]?.nutrients.micros).toEqual({vitamin_d_ug: 2});
    expect(foods[1]?.nutrients.micros).toEqual({vitamin_d_ug: 3});
    expect(foods[2]?.nutrients.micros).toEqual({});
  });

  it('throws with the food code on a negative nutrient', () => {
    const dir = newCaseDir();
    const file = path.join(dir, 'indb.csv');
    writeTable(file, [
      makeRow({
        code: 'NEG1',
        name: 'Negative food',
        values: {sodium_mg: -1},
      }),
    ]);
    expect(() => [...new IndbImporter(file).foods()]).toThrow(/NEG1/);
  });

  it('throws with the food code on a negative serving nutrient', () => {
    const dir = newCaseDir();
    const file = path.join(dir, 'indb.csv');
    writeTable(file, [
      makeRow({
        code: 'NEG2',
        name: 'Negative serving food',
        serving: {energy_kcal: -5},
      }),
    ]);
    expect(() => [...new IndbImporter(file).foods()]).toThrow(/NEG2/);
  });
});

describe('kcal_macros_disagree', () => {
  it('flags only when both gaps exceed the USDA limits', () => {
    const {foods} = importRows([
      makeRow({
        code: 'FLAG1',
        name: 'Flag food',
        values: {energy_kcal: 400, protein_g: 10, carb_g: 10, fat_g: 10},
      }),
      makeRow({
        code: 'FLAG2',
        name: 'Within quarter',
        values: {energy_kcal: 400, protein_g: 20, carb_g: 20, fat_g: 20},
      }),
      makeRow({
        code: 'FLAG3',
        name: 'Small gap',
        values: {energy_kcal: 100, protein_g: 7, carb_g: 7, fat_g: 7},
      }),
      makeRow({
        code: 'FLAG4',
        name: 'Missing fat',
        values: {energy_kcal: 400, protein_g: 10, carb_g: 10, fat_g: ''},
      }),
      makeRow({
        code: 'FLAG5',
        name: 'Much fibre',
        values: {
          energy_kcal: 400,
          protein_g: 10,
          carb_g: 10,
          fat_g: 10,
          fibre_g: 11,
        },
      }),
    ]);
    expect(foods[0]?.flags).toEqual(['kcal_macros_disagree']);
    expect(foods[1]?.flags).toEqual([]);
    expect(foods[2]?.flags).toEqual([]);
    expect(foods[3]?.flags).toEqual([]);
    expect(foods[4]?.flags).toEqual([]);
  });
});

describe('serving weights', () => {
  it('uses the median ratio and a lower-case unit', () => {
    const {foods} = importRows([
      makeRow({
        code: 'WEIGHT1',
        name: 'Weighted food',
        unit: ' Small Bowl ',
        values: {energy_kcal: 100, protein_g: 100, carb_g: 100},
        serving: {energy_kcal: 40, protein_g: 40.2, carb_g: 40.1},
      }),
    ]);
    expect(foods[0]?.serving_weights).toEqual([
      {unit: 'small bowl', grams: 40.1},
    ]);
  });

  it('uses only pairs where both values are more than zero', () => {
    const {foods} = importRows([
      makeRow({
        code: 'PAIR1',
        name: 'Pair food',
        values: {energy_kcal: 100, protein_g: 100, fat_g: 100},
        serving: {energy_kcal: 50, protein_g: '', fat_g: 0},
      }),
    ]);
    expect(foods[0]?.serving_weights).toEqual([]);
  });

  it('accepts ratios within 5 percent of the median', () => {
    const {foods} = importRows([
      makeRow({
        code: 'FIVE1',
        name: 'Five percent food',
        values: {energy_kcal: 100, protein_g: 100},
        serving: {energy_kcal: 50, protein_g: 52.5},
      }),
    ]);
    expect(foods[0]?.serving_weights).toEqual([{unit: 'serving', grams: 51.3}]);
  });

  it('gives no weight when ratios disagree by more than 5 percent', () => {
    const {importer, foods} = importRows([
      makeRow({
        code: 'BAD1',
        name: 'Disagreeing food',
        values: {energy_kcal: 100, protein_g: 100},
        serving: {energy_kcal: 50, protein_g: 60},
      }),
    ]);
    expect(foods[0]?.serving_weights).toEqual([]);
    expect(importer.counts().no_weight).toBe(1);
  });

  it.each(['', 'g', 'gm', 'ml', 'grams', 'ML'])(
    'gives no weight for the unit "%s"',
    unit => {
      const {importer, foods} = importRows([
        makeRow({
          code: 'UNIT1',
          name: 'Unit food',
          unit,
          values: {energy_kcal: 100, protein_g: 100},
          serving: {energy_kcal: 50, protein_g: 50},
        }),
      ]);
      expect(foods[0]?.serving_weights).toEqual([]);
      expect(importer.counts().no_weight).toBe(1);
    },
  );

  it('keeps weights below 10 g and above 800 g and counts them', () => {
    const {importer, foods} = importRows([
      makeRow({
        code: 'LOW1',
        name: 'Low weight food',
        values: {energy_kcal: 100, protein_g: 100},
        serving: {energy_kcal: 5, protein_g: 5},
      }),
      makeRow({
        code: 'HIGH1',
        name: 'High weight food',
        values: {energy_kcal: 100, protein_g: 100},
        serving: {energy_kcal: 900, protein_g: 900},
      }),
    ]);
    expect(foods[0]?.serving_weights).toEqual([{unit: 'serving', grams: 5}]);
    expect(foods[1]?.serving_weights).toEqual([{unit: 'serving', grams: 900}]);
    expect(importer.counts().weight_low).toBe(1);
    expect(importer.counts().weight_high).toBe(1);
    expect(importer.counts().with_weights).toBe(2);
  });

  it('rounds serving grams to one decimal', () => {
    const {foods} = importRows([
      makeRow({
        code: 'ROUND1',
        name: 'Rounded food',
        values: {energy_kcal: 100, protein_g: 100},
        serving: {energy_kcal: 12.3456, protein_g: 12.3456},
      }),
    ]);
    expect(foods[0]?.serving_weights).toEqual([{unit: 'serving', grams: 12.3}]);
  });
});

describe('counts', () => {
  it('reports every count after the import', () => {
    const {importer, foods} = importRows([
      makeRow({
        code: 'C1',
        name: 'Weighted food',
        unit: 'bowl',
        values: {energy_kcal: 100, protein_g: 100},
        serving: {energy_kcal: 50, protein_g: 50},
      }),
      makeRow({
        code: 'C2',
        name: 'Low weight (divided name) (Alias name)',
        unit: 'piece',
        values: {energy_kcal: 100, protein_g: 100},
        serving: {energy_kcal: 5, protein_g: 5},
      }),
      makeRow({
        code: 'C3',
        name: 'High weight food',
        unit: 'piece',
        values: {energy_kcal: 100, protein_g: 100},
        serving: {energy_kcal: 900, protein_g: 900},
      }),
      makeRow({
        code: 'C4',
        name: 'No unit food',
        unit: '',
        values: {energy_kcal: 100, protein_g: 100},
        serving: {energy_kcal: 50, protein_g: 50},
      }),
      makeRow({
        code: 'C5',
        name: 'No kcal food',
        unit: 'bowl',
        values: {energy_kcal: '', protein_g: 100},
        serving: {protein_g: 50},
      }),
      makeRow({code: '', name: 'Skipped one'}),
      makeRow({code: 'C6', name: ''}),
    ]);
    expect(foods).toHaveLength(5);
    expect(importer.counts()).toEqual({
      foods: 5,
      with_weights: 3,
      no_weight: 2,
      no_kcal: 1,
      skipped: 2,
      weight_low: 1,
      weight_high: 1,
      names_divided: 1,
    });
  });
});
