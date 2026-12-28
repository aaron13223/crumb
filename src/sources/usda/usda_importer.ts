/** @fileoverview Imports the SR Legacy and Foundation USDA CSV datasets. */
import fs from 'node:fs';
import path from 'node:path';
import type {
  CatalogFood,
  CatalogImporter,
  ImportCounts,
  InputFile,
} from '../../core/contracts/catalog.ts';
import {normalizeText} from '../../core/text/normalize.ts';
import type {Nutrients, ServingWeight} from '../../schemas/common.ts';
import {readCsv} from './csv.ts';

const MICRO_KEYS = [
  'calcium_mg',
  'iron_mg',
  'magnesium_mg',
  'zinc_mg',
  'potassium_mg',
  'cholesterol_mg',
  'saturated_fat_g',
  'vitamin_a_ug',
  'vitamin_c_mg',
  'vitamin_b12_ug',
  'folate_ug',
  'vitamin_d_ug',
] as const;

const KCAL_MIN_GAP = 30;
const KCAL_RELATIVE_GAP = 0.25;
// Fibre contributes fewer kcal than the 4 kcal/g used for carbohydrate.
const MUCH_FIBRE_G = 10;

type DatasetName = 'sr' | 'foundation';

interface NutrientRule {
  readonly key: string;
  readonly id: string;
  readonly legacyNbr: string;
  readonly unit: string;
  readonly priority: number;
}

const NUTRIENT_RULES: readonly NutrientRule[] = [
  {
    key: 'kcal',
    id: '1008',
    legacyNbr: '208',
    unit: 'KCAL',
    priority: 0,
  },
  {
    key: 'kcal',
    id: '2048',
    legacyNbr: '958',
    unit: 'KCAL',
    priority: 1,
  },
  {
    key: 'kcal',
    id: '2047',
    legacyNbr: '957',
    unit: 'KCAL',
    priority: 2,
  },
  {
    key: 'protein_g',
    id: '1003',
    legacyNbr: '203',
    unit: 'G',
    priority: 0,
  },
  {
    key: 'fat_g',
    id: '1004',
    legacyNbr: '204',
    unit: 'G',
    priority: 0,
  },
  {
    key: 'carbs_g',
    id: '1005',
    legacyNbr: '205',
    unit: 'G',
    priority: 0,
  },
  {
    key: 'fibre_g',
    id: '1079',
    legacyNbr: '291',
    unit: 'G',
    priority: 0,
  },
  {
    key: 'sugar_g',
    id: '2000',
    legacyNbr: '269',
    unit: 'G',
    priority: 0,
  },
  {
    key: 'sugar_g',
    id: '1063',
    legacyNbr: '269.3',
    unit: 'G',
    priority: 1,
  },
  {
    key: 'sodium_mg',
    id: '1093',
    legacyNbr: '307',
    unit: 'MG',
    priority: 0,
  },
  {
    key: 'calcium_mg',
    id: '1087',
    legacyNbr: '301',
    unit: 'MG',
    priority: 0,
  },
  {
    key: 'iron_mg',
    id: '1089',
    legacyNbr: '303',
    unit: 'MG',
    priority: 0,
  },
  {
    key: 'magnesium_mg',
    id: '1090',
    legacyNbr: '304',
    unit: 'MG',
    priority: 0,
  },
  {
    key: 'zinc_mg',
    id: '1095',
    legacyNbr: '309',
    unit: 'MG',
    priority: 0,
  },
  {
    key: 'potassium_mg',
    id: '1092',
    legacyNbr: '306',
    unit: 'MG',
    priority: 0,
  },
  {
    key: 'cholesterol_mg',
    id: '1253',
    legacyNbr: '601',
    unit: 'MG',
    priority: 0,
  },
  {
    key: 'saturated_fat_g',
    id: '1258',
    legacyNbr: '606',
    unit: 'G',
    priority: 0,
  },
  {
    key: 'vitamin_a_ug',
    id: '1106',
    legacyNbr: '320',
    unit: 'UG',
    priority: 0,
  },
  {
    key: 'vitamin_c_mg',
    id: '1162',
    legacyNbr: '401',
    unit: 'MG',
    priority: 0,
  },
  {
    key: 'vitamin_b12_ug',
    id: '1178',
    legacyNbr: '418',
    unit: 'UG',
    priority: 0,
  },
  {
    key: 'folate_ug',
    id: '1177',
    legacyNbr: '417',
    unit: 'UG',
    priority: 0,
  },
  {
    key: 'vitamin_d_ug',
    id: '1114',
    legacyNbr: '328',
    unit: 'UG',
    priority: 0,
  },
  {
    key: 'alcohol',
    id: '1018',
    legacyNbr: '221',
    unit: 'G',
    priority: 0,
  },
];

interface NutrientDefinition {
  readonly id: string;
  readonly nutrientNbr: string;
  readonly unit: string;
}

interface ResolvedNutrient {
  readonly key: string;
  readonly priority: number;
}

interface NutrientValue {
  readonly value: number;
  readonly priority: number;
}

interface ListedFood {
  readonly fdcId: string;
  readonly ndb: string;
}

interface FoodMeta {
  readonly description: string;
  readonly publicationDate: string;
}

interface SelectedFood {
  readonly fdcId: string;
  readonly ndb: string;
  readonly description: string;
}

interface DatasetResult {
  readonly foods: CatalogFood[];
  readonly withWeights: number;
  readonly noKcal: number;
  readonly droppedWeights: number;
}

function emptyCounts(): ImportCounts {
  return {
    sr_foods: 0,
    sr_with_weights: 0,
    sr_no_kcal: 0,
    foundation_foods: 0,
    foundation_with_weights: 0,
    foundation_no_kcal: 0,
    dropped_weights: 0,
  };
}

function cell(row: readonly string[], index: number): string {
  return row[index] ?? '';
}

function findColumn(header: readonly string[], name: string): number | null {
  const wanted = name.toLowerCase();
  const index = header.findIndex(
    column => column.trim().toLowerCase() === wanted,
  );
  return index === -1 ? null : index;
}

function requireColumn(
  header: readonly string[],
  name: string,
  filePath: string,
): number {
  const index = findColumn(header, name);
  if (index === null) {
    throw new Error(`CSV file ${filePath} is missing column "${name}".`);
  }
  return index;
}

function parseNumber(raw: string): number | null {
  const text = raw.trim();
  if (text === '') return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function unitMatches(actual: string, expected: string): boolean {
  const unit = actual.trim().toUpperCase();
  if (expected === 'UG') {
    return unit === 'UG' || unit === 'MCG' || unit === 'µG';
  }
  return unit === expected;
}

function buildNutrientSlots(
  rules: readonly NutrientRule[],
  byId: ReadonlyMap<string, NutrientDefinition>,
  byNbr: ReadonlyMap<string, NutrientDefinition>,
): Map<string, ResolvedNutrient> {
  const slots = new Map<string, ResolvedNutrient>();
  for (const rule of rules) {
    let definition: NutrientDefinition | null = null;
    for (const key of [rule.id, rule.legacyNbr]) {
      const candidate = byId.get(key) ?? byNbr.get(key) ?? null;
      if (candidate !== null && unitMatches(candidate.unit, rule.unit)) {
        definition = candidate;
        break;
      }
    }
    if (definition === null) continue;
    const slot: ResolvedNutrient = {
      key: rule.key,
      priority: rule.priority,
    };
    for (const rawId of [
      rule.id,
      rule.legacyNbr,
      definition.id,
      definition.nutrientNbr,
    ]) {
      if (rawId === '') continue;
      const existing = slots.get(rawId);
      if (existing === undefined || rule.priority < existing.priority) {
        slots.set(rawId, slot);
      }
    }
  }
  return slots;
}

function readNutrientSlots(dir: string): Map<string, ResolvedNutrient> {
  const filePath = path.join(dir, 'nutrient.csv');
  const table = readCsv(filePath);
  const unitIndex = requireColumn(table.header, 'unit_name', filePath);
  const idIndex = findColumn(table.header, 'id');
  const nbrIndex = findColumn(table.header, 'nutrient_nbr');
  if (idIndex === null && nbrIndex === null) {
    throw new Error(
      `CSV file ${filePath} is missing column "id" or "nutrient_nbr".`,
    );
  }
  const byId = new Map<string, NutrientDefinition>();
  const byNbr = new Map<string, NutrientDefinition>();
  for (const row of table.rows()) {
    const id = idIndex === null ? '' : cell(row, idIndex).trim();
    const nutrientNbr = nbrIndex === null ? '' : cell(row, nbrIndex).trim();
    if (id === '' && nutrientNbr === '') continue;
    const definition: NutrientDefinition = {
      id: id === '' ? nutrientNbr : id,
      nutrientNbr,
      unit: cell(row, unitIndex).trim(),
    };
    byId.set(definition.id, definition);
    if (definition.nutrientNbr !== '') {
      byNbr.set(definition.nutrientNbr, definition);
    }
  }
  return buildNutrientSlots(NUTRIENT_RULES, byId, byNbr);
}

function readListEntries(filePath: string): ListedFood[] {
  const table = readCsv(filePath);
  const fdcIndex = requireColumn(table.header, 'fdc_id', filePath);
  const ndbIndex = findColumn(table.header, 'NDB_number');
  const entries: ListedFood[] = [];
  for (const row of table.rows()) {
    const fdcId = cell(row, fdcIndex).trim();
    if (fdcId === '') continue;
    entries.push({
      fdcId,
      ndb: ndbIndex === null ? '' : cell(row, ndbIndex).trim(),
    });
  }
  return entries;
}

function readFoodMetadata(
  filePath: string,
  wantedIds: ReadonlySet<string>,
): Map<string, FoodMeta> {
  const table = readCsv(filePath);
  const fdcIndex = requireColumn(table.header, 'fdc_id', filePath);
  const descriptionIndex = requireColumn(table.header, 'description', filePath);
  const publicationIndex = findColumn(table.header, 'publication_date');
  const metadata = new Map<string, FoodMeta>();
  for (const row of table.rows()) {
    const fdcId = cell(row, fdcIndex).trim();
    if (!wantedIds.has(fdcId)) continue;
    metadata.set(fdcId, {
      description: cell(row, descriptionIndex),
      publicationDate:
        publicationIndex === null ? '' : cell(row, publicationIndex).trim(),
    });
  }
  return metadata;
}

function isNewer(
  candidate: ListedFood,
  current: ListedFood,
  metadata: ReadonlyMap<string, FoodMeta>,
): boolean {
  const candidateDate = metadata.get(candidate.fdcId)?.publicationDate ?? '';
  const currentDate = metadata.get(current.fdcId)?.publicationDate ?? '';
  if (candidateDate !== currentDate) return candidateDate > currentDate;
  const candidateId = Number(candidate.fdcId);
  const currentId = Number(current.fdcId);
  if (
    Number.isFinite(candidateId) &&
    Number.isFinite(currentId) &&
    candidateId !== currentId
  ) {
    return candidateId > currentId;
  }
  return candidate.fdcId > current.fdcId;
}

function newestPerNdb(
  entries: readonly ListedFood[],
  metadata: ReadonlyMap<string, FoodMeta>,
): ListedFood[] {
  const winners = new Map<string, ListedFood>();
  for (const entry of entries) {
    if (entry.ndb === '') continue;
    const current = winners.get(entry.ndb);
    if (current === undefined || isNewer(entry, current, metadata)) {
      winners.set(entry.ndb, entry);
    }
  }
  return entries.filter(
    entry => entry.ndb === '' || winners.get(entry.ndb) === entry,
  );
}

function readMeasureUnits(dir: string): Map<string, string> {
  const filePath = path.join(dir, 'measure_unit.csv');
  const units = new Map<string, string>();
  if (!fs.existsSync(filePath)) return units;
  const table = readCsv(filePath);
  const idIndex = requireColumn(table.header, 'id', filePath);
  const nameIndex = requireColumn(table.header, 'name', filePath);
  for (const row of table.rows()) {
    units.set(cell(row, idIndex).trim(), cell(row, nameIndex).trim());
  }
  return units;
}

function meaningfulUnit(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const lower = trimmed.toLowerCase();
  if (lower === 'undetermined' || lower === 'quantity not specified') {
    return null;
  }
  return trimmed;
}

const LEADING_QUANTITY =
  /^\s*(?:(?:\d+\s+)?\d+\s*\/\s*\d+|\d+(?:\.\d+)?)\s+(.+)$/;

function withoutLeadingAmount(text: string): string {
  if (/^\s*(?:\d+(?:\.\d+)?|\d+\s*\/\s*\d+)\s*$/.test(text)) return '';
  const match = LEADING_QUANTITY.exec(text);
  return (match?.[1] ?? text).trim();
}

function readPortionWeights(
  dir: string,
  selectedIds: ReadonlySet<string>,
): {weightsByFood: Map<string, ServingWeight[]>; droppedWeights: number} {
  const filePath = path.join(dir, 'food_portion.csv');
  const table = readCsv(filePath);
  const fdcIndex = requireColumn(table.header, 'fdc_id', filePath);
  const amountIndex = requireColumn(table.header, 'amount', filePath);
  const gramIndex = requireColumn(table.header, 'gram_weight', filePath);
  const modifierIndex = findColumn(table.header, 'modifier');
  const descriptionIndex = findColumn(table.header, 'portion_description');
  const unitIndex = findColumn(table.header, 'measure_unit_id');
  const measureUnits = readMeasureUnits(dir);
  const weightsByFood = new Map<string, ServingWeight[]>();
  const seenByFood = new Map<string, Set<string>>();
  let droppedWeights = 0;

  for (const row of table.rows()) {
    const fdcId = cell(row, fdcIndex).trim();
    if (!selectedIds.has(fdcId)) continue;

    const amount = parseNumber(cell(row, amountIndex));
    const gramWeight = parseNumber(cell(row, gramIndex));
    if (
      amount === null ||
      amount <= 0 ||
      gramWeight === null ||
      gramWeight <= 0
    ) {
      droppedWeights++;
      continue;
    }
    const grams = gramWeight / amount;
    if (!Number.isFinite(grams) || grams <= 0) {
      droppedWeights++;
      continue;
    }

    const candidates: string[] = [];
    if (modifierIndex !== null) candidates.push(cell(row, modifierIndex));
    if (descriptionIndex !== null) {
      candidates.push(cell(row, descriptionIndex));
    }
    if (unitIndex !== null) {
      const unitId = cell(row, unitIndex).trim();
      candidates.push(measureUnits.get(unitId) ?? '');
    }
    let chosen: string | null = null;
    for (const candidate of candidates) {
      chosen = meaningfulUnit(candidate);
      if (chosen !== null) break;
    }
    if (chosen === null) {
      droppedWeights++;
      continue;
    }
    const unit = withoutLeadingAmount(chosen);
    if (unit === '') {
      droppedWeights++;
      continue;
    }

    let seen = seenByFood.get(fdcId);
    if (seen === undefined) {
      seen = new Set<string>();
      seenByFood.set(fdcId, seen);
    }
    const key = `${unit}\u0000${grams}`;
    if (seen.has(key)) {
      droppedWeights++;
      continue;
    }
    seen.add(key);

    let weights = weightsByFood.get(fdcId);
    if (weights === undefined) {
      weights = [];
      weightsByFood.set(fdcId, weights);
    }
    weights.push({unit, grams});
  }

  return {weightsByFood, droppedWeights};
}

function streamNutrientValues(
  dir: string,
  selectedIds: ReadonlySet<string>,
  slots: ReadonlyMap<string, ResolvedNutrient>,
): Map<string, Map<string, NutrientValue>> {
  const filePath = path.join(dir, 'food_nutrient.csv');
  const table = readCsv(filePath);
  const fdcIndex = requireColumn(table.header, 'fdc_id', filePath);
  const amountIndex = requireColumn(table.header, 'amount', filePath);
  const nutrientIdIndex = findColumn(table.header, 'nutrient_id');
  const nutrientNbrIndex = findColumn(table.header, 'nutrient_nbr');
  const nutrientIndex = nutrientIdIndex ?? nutrientNbrIndex;
  if (nutrientIndex === null) {
    throw new Error(
      `CSV file ${filePath} is missing column "nutrient_id" or "nutrient_nbr".`,
    );
  }
  const byFood = new Map<string, Map<string, NutrientValue>>();

  for (const row of table.rows()) {
    const fdcId = cell(row, fdcIndex).trim();
    if (!selectedIds.has(fdcId)) continue;
    const rawNutrientId = cell(row, nutrientIndex).trim();
    const slot = slots.get(rawNutrientId);
    if (slot === undefined) continue;
    const amount = parseNumber(cell(row, amountIndex));
    if (amount === null || amount < 0) continue;

    let values = byFood.get(fdcId);
    if (values === undefined) {
      values = new Map<string, NutrientValue>();
      byFood.set(fdcId, values);
    }
    const existing = values.get(slot.key);
    if (existing === undefined || slot.priority < existing.priority) {
      values.set(slot.key, {value: amount, priority: slot.priority});
    }
  }
  return byFood;
}

function nutrientsFromValues(
  values: ReadonlyMap<string, NutrientValue> | undefined,
): Nutrients {
  const valueOf = (key: string): number | null =>
    values?.get(key)?.value ?? null;
  const micros: Record<string, number> = {};
  for (const key of MICRO_KEYS) {
    const value = values?.get(key)?.value;
    if (value !== undefined) micros[key] = value;
  }
  return {
    kcal: valueOf('kcal'),
    protein_g: valueOf('protein_g'),
    carbs_g: valueOf('carbs_g'),
    fat_g: valueOf('fat_g'),
    fibre_g: valueOf('fibre_g'),
    sugar_g: valueOf('sugar_g'),
    sodium_mg: valueOf('sodium_mg'),
    micros,
  };
}

function hasAlcohol(
  values: ReadonlyMap<string, NutrientValue> | undefined,
): boolean {
  const value = values?.get('alcohol')?.value;
  return value !== undefined && value > 0;
}

function kcalMacrosDisagree(nutrients: Nutrients, alcohol: boolean): boolean {
  if (alcohol) return false;
  if (nutrients.fibre_g !== null && nutrients.fibre_g > MUCH_FIBRE_G) {
    return false;
  }
  const {kcal, protein_g, carbs_g, fat_g} = nutrients;
  if (
    kcal === null ||
    protein_g === null ||
    carbs_g === null ||
    fat_g === null
  ) {
    return false;
  }
  const expected = 4 * protein_g + 4 * carbs_g + 9 * fat_g;
  const gap = Math.abs(kcal - expected);
  return gap > KCAL_MIN_GAP && gap > KCAL_RELATIVE_GAP * kcal;
}

function uppercaseCompanyWords(first: string): string | null {
  const trimmed = first.trim();
  if (trimmed === '') return null;
  const words = trimmed.match(/[A-Za-z][A-Za-z'&.-]*/g) ?? [];
  let hasLongWord = false;
  for (const word of words) {
    const letters = word.replace(/[^A-Za-z]/g, '');
    if (letters === '') continue;
    if (letters !== letters.toUpperCase()) return null;
    if (letters.length >= 2) hasLongWord = true;
  }
  return hasLongWord ? trimmed : null;
}

function brandFromDescription(description: string): string | null {
  const first = description.split(',', 1)[0] ?? '';
  return uppercaseCompanyWords(first);
}

function allCapsWord(text: string): boolean {
  const words = text.match(/[A-Za-z]{2,}/g) ?? [];
  return words.some(word => word === word.toUpperCase());
}

function naturalAlias(
  description: string,
  brand: string | null,
): string | null {
  if (brand !== null) return null;
  const parts = description.split(',').map(part => part.trim());
  if (parts.length !== 2) return null;
  const main = parts[0] ?? '';
  const qualifier = parts[1] ?? '';
  if (
    main === '' ||
    qualifier === '' ||
    /[()]/.test(description) ||
    allCapsWord(qualifier)
  ) {
    return null;
  }
  const alias = `${qualifier} ${main}`.toLowerCase();
  return normalizeText(alias) === normalizeText(description) ? null : alias;
}

function loadDataset(name: DatasetName, dir: string): DatasetResult {
  const listFile =
    name === 'foundation' ? 'foundation_food.csv' : 'sr_legacy_food.csv';
  const entries = readListEntries(path.join(dir, listFile));
  const wantedIds = new Set(entries.map(entry => entry.fdcId));
  const metadata = readFoodMetadata(path.join(dir, 'food.csv'), wantedIds);
  const chosen =
    name === 'foundation' ? newestPerNdb(entries, metadata) : entries;
  const selected: SelectedFood[] = [];
  for (const entry of chosen) {
    const meta = metadata.get(entry.fdcId);
    if (meta === undefined || meta.description.trim() === '') continue;
    selected.push({
      fdcId: entry.fdcId,
      ndb: entry.ndb.trim(),
      description: meta.description,
    });
  }

  const selectedIds = new Set(selected.map(item => item.fdcId));
  const portions = readPortionWeights(dir, selectedIds);
  const slots = readNutrientSlots(dir);
  const valuesByFood = streamNutrientValues(dir, selectedIds, slots);

  const foods: CatalogFood[] = [];
  let withWeights = 0;
  let noKcal = 0;
  for (const item of selected) {
    const values = valuesByFood.get(item.fdcId);
    const nutrients = nutrientsFromValues(values);
    const flags: string[] = [];
    if (kcalMacrosDisagree(nutrients, hasAlcohol(values))) {
      flags.push('kcal_macros_disagree');
    }
    const brand = name === 'sr' ? brandFromDescription(item.description) : null;
    const alias = naturalAlias(item.description, brand);
    const servingWeights = portions.weightsByFood.get(item.fdcId) ?? [];
    if (servingWeights.length > 0) withWeights++;
    if (nutrients.kcal === null) noKcal++;
    const stableId =
      item.ndb === ''
        ? null
        : `${name === 'sr' ? 'sr_legacy' : 'foundation'}/${item.ndb}`;
    foods.push({
      food_key: `usda:${item.fdcId}`,
      name: item.description,
      aliases: alias === null ? [] : [alias],
      brand,
      rank: null,
      nutrients,
      serving_weights: servingWeights,
      flags,
      blocked: false,
      ...(stableId === null ? {} : {stable_id: stableId}),
    });
  }

  return {
    foods,
    withWeights,
    noKcal,
    droppedWeights: portions.droppedWeights,
  };
}

/** Files that the importer reads in each USDA folder. */
const SHARED_FILES = [
  'food.csv',
  'food_nutrient.csv',
  'food_portion.csv',
  'measure_unit.csv',
  'nutrient.csv',
] as const;

/** Imports SR Legacy and Foundation USDA CSV folders as catalog foods. */
export class UsdaImporter implements CatalogImporter {
  readonly source: 'usda' = 'usda';
  private readonly srLegacyDir: string | undefined;
  private readonly foundationDir: string | undefined;
  private resultCounts: ImportCounts = emptyCounts();

  constructor(options: {srLegacyDir?: string; foundationDir?: string}) {
    this.srLegacyDir = options.srLegacyDir;
    this.foundationDir = options.foundationDir;
  }

  foods(): Iterable<CatalogFood> {
    this.resultCounts = emptyCounts();
    let foundationResult: DatasetResult | null = null;
    if (this.foundationDir !== undefined) {
      foundationResult = loadDataset('foundation', this.foundationDir);
      this.recordCounts('foundation', foundationResult);
    }
    let srResult: DatasetResult | null = null;
    if (this.srLegacyDir !== undefined) {
      srResult = loadDataset('sr', this.srLegacyDir);
      this.recordCounts('sr', srResult);
    }
    return [...(srResult?.foods ?? []), ...(foundationResult?.foods ?? [])];
  }

  inputFiles(): readonly InputFile[] {
    const files: InputFile[] = [];
    const add = (prefix: string, dir: string | undefined, list: string) => {
      if (dir === undefined) return;
      for (const name of [list, ...SHARED_FILES]) {
        const file = path.join(dir, name);
        if (fs.existsSync(file)) {
          files.push({name: `${prefix}/${name}`, path: file});
        }
      }
    };
    add('sr_legacy', this.srLegacyDir, 'sr_legacy_food.csv');
    add('foundation', this.foundationDir, 'foundation_food.csv');
    return files;
  }

  counts(): ImportCounts {
    return {...this.resultCounts};
  }

  private recordCounts(name: DatasetName, result: DatasetResult): void {
    this.resultCounts[`${name}_foods`] = result.foods.length;
    this.resultCounts[`${name}_with_weights`] = result.withWeights;
    this.resultCounts[`${name}_no_kcal`] = result.noKcal;
    this.resultCounts.dropped_weights =
      (this.resultCounts.dropped_weights ?? 0) + result.droppedWeights;
  }
}
