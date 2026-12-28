/** @fileoverview Imports the Indian Nutrient Databank from a CSV file. */
import type {
  CatalogFood,
  CatalogImporter,
  ImportCounts,
  InputFile,
} from '../../core/contracts/catalog.ts';
import {normalizeText} from '../../core/text/normalize.ts';
import {isCatalogKey} from '../../schemas/common.ts';
import type {Nutrients, ServingWeight} from '../../schemas/common.ts';
import {readCsv} from '../usda/csv.ts';

/** The nutrient columns of the source, in header order. */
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

const KCAL_MIN_GAP = 30;
const KCAL_RELATIVE_GAP = 0.25;
// Fibre contributes fewer kcal than the 4 kcal/g used for carbohydrate.
const MUCH_FIBRE_G = 10;

/** Words that describe how a food is made and do not give a second name. */
const DESCRIPTION_WORDS = new Set([
  'baked',
  'boiled',
  'cooked',
  'curry',
  'deep',
  'dry',
  'fried',
  'grilled',
  'medium',
  'pan',
  'raw',
  'roasted',
  'salted',
  'steamed',
  'stir',
  'stirred',
  'thick',
  'thin',
  'toasted',
  'vegetarian',
  'wet',
]);

const DESCRIPTION_PHRASES = new Set(['indian style', 'english style']);

/** Metric mass and volume units are not a unit of one serving. */
const METRIC_UNIT =
  /^(?:g|gm|gms|gr|gram|grams|kg|kgs|kilogram|kilograms|mg|milligram|milligrams|ml|mls|milliliter|milliliters|millilitre|millilitres|cc|l|ltr|liter|liters|litre|litres)$/;

interface MicroRule {
  readonly source: string;
  readonly key: string;
  readonly scale: number;
}

const MICRO_RULES: readonly MicroRule[] = [
  {source: 'freesugar_g', key: 'free_sugar_g', scale: 1},
  {source: 'sfa_mg', key: 'saturated_fat_g', scale: 0.001},
  {source: 'mufa_mg', key: 'monounsaturated_fat_g', scale: 0.001},
  {source: 'pufa_mg', key: 'polyunsaturated_fat_g', scale: 0.001},
  {source: 'cholesterol_mg', key: 'cholesterol_mg', scale: 1},
  {source: 'calcium_mg', key: 'calcium_mg', scale: 1},
  {source: 'phosphorus_mg', key: 'phosphorus_mg', scale: 1},
  {source: 'magnesium_mg', key: 'magnesium_mg', scale: 1},
  {source: 'potassium_mg', key: 'potassium_mg', scale: 1},
  {source: 'iron_mg', key: 'iron_mg', scale: 1},
  {source: 'copper_mg', key: 'copper_mg', scale: 1},
  {source: 'selenium_ug', key: 'selenium_ug', scale: 1},
  {source: 'chromium_mg', key: 'chromium_mg', scale: 1},
  {source: 'manganese_mg', key: 'manganese_mg', scale: 1},
  {source: 'molybdenum_mg', key: 'molybdenum_mg', scale: 1},
  {source: 'zinc_mg', key: 'zinc_mg', scale: 1},
  {source: 'vita_ug', key: 'vitamin_a_ug', scale: 1},
  {source: 'vite_mg', key: 'vitamin_e_mg', scale: 1},
  {source: 'vitk1_ug', key: 'vitamin_k1_ug', scale: 1},
  {source: 'vitk2_ug', key: 'vitamin_k2_ug', scale: 1},
  {source: 'folate_ug', key: 'folate_ug', scale: 1},
  {source: 'vitb1_mg', key: 'vitamin_b1_mg', scale: 1},
  {source: 'vitb2_mg', key: 'vitamin_b2_mg', scale: 1},
  {source: 'vitb3_mg', key: 'vitamin_b3_mg', scale: 1},
  {source: 'vitb5_mg', key: 'vitamin_b5_mg', scale: 1},
  {source: 'vitb6_mg', key: 'vitamin_b6_mg', scale: 1},
  {source: 'vitb7_ug', key: 'vitamin_b7_ug', scale: 1},
  {source: 'vitc_mg', key: 'vitamin_c_mg', scale: 1},
  {source: 'carotenoids_ug', key: 'carotenoids_ug', scale: 1},
];

interface ParenGroup {
  readonly start: number;
  readonly end: number;
  readonly content: string;
}

interface NameParts {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly divided: boolean;
}

interface RowValues {
  readonly base: ReadonlyMap<string, number | null>;
  readonly serving: ReadonlyMap<string, number | null>;
}

function emptyCounts(): ImportCounts {
  return {
    foods: 0,
    with_weights: 0,
    no_weight: 0,
    no_kcal: 0,
    skipped: 0,
    weight_low: 0,
    weight_high: 0,
    names_divided: 0,
  };
}

function normalizeSpace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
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

function checkedValue(
  row: readonly string[],
  index: number,
  code: string,
  column: string,
): number | null {
  const value = parseNumber(cell(row, index));
  if (value !== null && value < 0) {
    throw new Error(
      `Food code "${code}" has a negative value in column "${column}".`,
    );
  }
  return value;
}

function topLevelParenGroups(text: string): ParenGroup[] {
  const groups: ParenGroup[] = [];
  let depth = 0;
  let start = -1;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '(') {
      if (depth === 0) start = index;
      depth++;
    } else if (char === ')' && depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        groups.push({
          start,
          end: index + 1,
          content: text.slice(start + 1, index),
        });
        start = -1;
      }
    }
  }
  return groups;
}

function isDescription(raw: string): boolean {
  const text = normalizeSpace(raw).toLowerCase();
  if (text === '' || text.includes('(') || text.includes(')')) return false;
  if (DESCRIPTION_WORDS.has(text) || DESCRIPTION_PHRASES.has(text)) return true;
  if (/^with [a-z][a-z -]*$/.test(text)) return true;
  if (/^[a-z]+ style$/.test(text)) return true;
  const words = text.split(' ');
  return words.length > 1 && words.every(word => DESCRIPTION_WORDS.has(word));
}

function commonPrefix(lists: readonly (readonly string[])[]): string[] {
  const first = lists[0];
  if (first === undefined) return [];
  let length = first.length;
  for (const list of lists.slice(1)) {
    let index = 0;
    while (
      index < length &&
      index < list.length &&
      first[index] === list[index]
    ) {
      index++;
    }
    length = index;
  }
  return first.slice(0, length);
}

function commonSuffix(lists: readonly (readonly string[])[]): string[] {
  const first = lists[0];
  if (first === undefined) return [];
  let length = first.length;
  for (const list of lists.slice(1)) {
    let index = 0;
    while (
      index < length &&
      index < list.length &&
      first[first.length - 1 - index] === list[list.length - 1 - index]
    ) {
      index++;
    }
    length = index;
  }
  return length === 0 ? [] : first.slice(first.length - length);
}

// A comma can divide names, or can be part of a name with "aur" or "and".
function splitAliases(raw: string): string[] {
  const divider = /\b(?:aur|and)\b/i.test(raw) ? /;/ : /[;,]/;
  return raw.split(divider).flatMap(splitAtSlash);
}

// A one-word part takes the shared context of the other parts.
function splitAtSlash(raw: string): string[] {
  const parts = raw
    .split('/')
    .map(part => normalizeSpace(part))
    .filter(part => part !== '');
  if (parts.length <= 1) return parts;
  const wordLists = parts.map(part => part.split(' '));
  const multi = wordLists
    .map((words, index) => ({words, index}))
    .filter(item => item.words.length > 1);
  if (multi.length === 0) return parts;

  const suffix = commonSuffix(multi.map(item => item.words.slice(1)));
  const prefix = commonPrefix(multi.map(item => item.words.slice(0, -1)));
  const firstMulti = multi[0]?.index ?? 0;
  const lastMulti = multi[multi.length - 1]?.index ?? parts.length - 1;
  const result: string[] = [];

  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    const words = wordLists[index];
    if (part === undefined || words === undefined) continue;
    if (words.length > 1) {
      result.push(part);
      continue;
    }
    if (index < firstMulti && suffix.length > 0) {
      result.push([part, ...suffix].join(' '));
    } else if (index > lastMulti && prefix.length > 0) {
      result.push([...prefix, part].join(' '));
    } else if (index > firstMulti && index < lastMulti && suffix.length > 0) {
      result.push([part, ...suffix].join(' '));
    } else {
      result.push(part);
    }
  }
  return result;
}

function aliasesFromGroup(raw: string): string[] {
  const text = normalizeSpace(raw);
  if (text === '') return [];
  const nested = topLevelParenGroups(text);
  if (nested.length === 0) return splitAliases(text);

  let base = '';
  let last = 0;
  const keptDescriptions: string[] = [];
  for (const group of nested) {
    base += text.slice(last, group.start);
    last = group.end;
    const inner = normalizeSpace(group.content);
    if (isDescription(inner)) keptDescriptions.push(inner);
    else base += ` ${inner} `;
  }
  base += text.slice(last);
  const phrase = normalizeSpace(
    [base, ...keptDescriptions.map(inner => `(${inner})`)].join(' '),
  );
  return phrase === '' ? [] : splitAliases(phrase);
}

function dedupeAliases(aliases: readonly string[], mainName: string): string[] {
  const seen = new Set<string>([normalizeText(mainName)]);
  const result: string[] = [];
  for (const alias of aliases) {
    const normalized = normalizeText(alias);
    if (normalized === '' || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(alias);
  }
  return result;
}

function parseFoodName(raw: string): NameParts {
  const text = normalizeSpace(raw);
  const groups = topLevelParenGroups(text);
  if (groups.length === 0) {
    return {name: text, aliases: [], divided: false};
  }

  let base = '';
  let last = 0;
  const keptDescriptions: string[] = [];
  const aliasGroups: string[] = [];
  for (const group of groups) {
    base += text.slice(last, group.start);
    last = group.end;
    const content = normalizeSpace(group.content);
    if (isDescription(content)) keptDescriptions.push(content);
    else aliasGroups.push(content);
  }
  base += text.slice(last);

  let name = normalizeSpace(base);
  if (name === '') return {name: text, aliases: [], divided: false};
  if (keptDescriptions.length > 0) {
    const kept = keptDescriptions.map(content => `(${content})`).join(' ');
    name = normalizeSpace(`${name} ${kept}`);
  }

  const aliases: string[] = [];
  for (const content of aliasGroups) {
    aliases.push(...aliasesFromGroup(content));
  }
  const unique = dedupeAliases(aliases, name);
  return {name, aliases: unique, divided: unique.length > 0};
}

// This is a copy of the private USDA rule. INDB has no alcohol column.
function kcalMacrosDisagree(nutrients: Nutrients): boolean {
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

function medianOf(sorted: readonly number[]): number {
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  if (upper === undefined) return 0;
  if (sorted.length % 2 === 1) return upper;
  const lower = sorted[middle - 1];
  return lower === undefined ? upper : (lower + upper) / 2;
}

function servingWeight(
  unitRaw: string,
  values: RowValues,
): ServingWeight | null {
  const unit = normalizeSpace(unitRaw).toLowerCase();
  if (unit === '' || METRIC_UNIT.test(unit)) return null;

  const ratios: number[] = [];
  for (const column of NUTRIENT_COLUMNS) {
    const base = values.base.get(column) ?? null;
    const serving = values.serving.get(column) ?? null;
    if (base !== null && serving !== null && base > 0 && serving > 0) {
      ratios.push((serving / base) * 100);
    }
  }
  if (ratios.length < 2) return null;

  const sorted = [...ratios].sort((a, b) => a - b);
  const median = medianOf(sorted);
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  if (min === undefined || max === undefined) return null;
  if (max - min > 0.05 * median) return null;

  const grams = Math.round(median * 10) / 10;
  if (!Number.isFinite(grams) || grams <= 0) return null;
  return {unit, grams};
}

function buildNutrients(values: RowValues): Nutrients {
  const micros: Record<string, number> = {};
  for (const rule of MICRO_RULES) {
    const value = values.base.get(rule.source) ?? null;
    if (value !== null && value > 0) {
      micros[rule.key] = value * rule.scale;
    }
  }

  // USDA gives vitamin D as the sum of D2 and D3. INDB gives each part.
  const d2 = values.base.get('vitd2_ug') ?? null;
  const d3 = values.base.get('vitd3_ug') ?? null;
  const vitaminD =
    (d2 !== null && d2 > 0 ? d2 : 0) + (d3 !== null && d3 > 0 ? d3 : 0);
  if (vitaminD > 0) micros.vitamin_d_ug = vitaminD;

  const sodium = values.base.get('sodium_mg') ?? null;
  return {
    kcal: values.base.get('energy_kcal') ?? null,
    protein_g: values.base.get('protein_g') ?? null,
    carbs_g: values.base.get('carb_g') ?? null,
    fat_g: values.base.get('fat_g') ?? null,
    fibre_g: values.base.get('fibre_g') ?? null,
    sugar_g: null,
    sodium_mg: sodium !== null && sodium > 0 ? sodium : null,
    micros,
  };
}

/** Reads the "Nutrient Data" sheet of INDB, saved as CSV. */
export class IndbImporter implements CatalogImporter {
  readonly source: 'indb' = 'indb';
  private readonly file: string;
  private resultCounts: ImportCounts = emptyCounts();

  constructor(file: string) {
    this.file = file;
  }

  inputFiles(): readonly InputFile[] {
    return [{name: 'indb.csv', path: this.file}];
  }

  *foods(): Iterable<CatalogFood> {
    const counts = emptyCounts();
    this.resultCounts = counts;
    const table = readCsv(this.file);
    const codeIndex = requireColumn(table.header, 'food_code', this.file);
    const nameIndex = requireColumn(table.header, 'food_name', this.file);
    const unitIndex = requireColumn(table.header, 'servings_unit', this.file);
    const baseIndexes = new Map<string, number>();
    const servingIndexes = new Map<string, number>();
    for (const column of NUTRIENT_COLUMNS) {
      baseIndexes.set(column, requireColumn(table.header, column, this.file));
      const servingColumn = `unit_serving_${column}`;
      servingIndexes.set(
        column,
        requireColumn(table.header, servingColumn, this.file),
      );
    }

    const seenCodes = new Set<string>();
    for (const row of table.rows()) {
      const code = normalizeSpace(cell(row, codeIndex));
      const rawName = normalizeSpace(cell(row, nameIndex));
      if (code === '' || rawName === '') {
        counts.skipped = (counts.skipped ?? 0) + 1;
        continue;
      }

      const lowerCode = code.toLowerCase();
      if (!isCatalogKey(`indb:${lowerCode}`)) {
        throw new Error(
          `Food code "${code}" is not correct. Use only letters and digits.`,
        );
      }
      if (seenCodes.has(lowerCode)) {
        throw new Error(`Food code "${code}" is in the file two times.`);
      }
      seenCodes.add(lowerCode);

      const base = new Map<string, number | null>();
      const serving = new Map<string, number | null>();
      for (const column of NUTRIENT_COLUMNS) {
        const baseIndex = baseIndexes.get(column);
        const servingIndex = servingIndexes.get(column);
        if (baseIndex === undefined || servingIndex === undefined) continue;
        base.set(column, checkedValue(row, baseIndex, code, column));
        serving.set(
          column,
          checkedValue(row, servingIndex, code, `unit_serving_${column}`),
        );
      }

      const values: RowValues = {base, serving};
      const nutrients = buildNutrients(values);
      const names = parseFoodName(rawName);
      const weight = servingWeight(cell(row, unitIndex), values);
      const flags: string[] = [];
      if (kcalMacrosDisagree(nutrients)) flags.push('kcal_macros_disagree');

      counts.foods = (counts.foods ?? 0) + 1;
      if (weight !== null) {
        counts.with_weights = (counts.with_weights ?? 0) + 1;
        if (weight.grams < 10) {
          counts.weight_low = (counts.weight_low ?? 0) + 1;
        }
        if (weight.grams > 800) {
          counts.weight_high = (counts.weight_high ?? 0) + 1;
        }
      } else {
        counts.no_weight = (counts.no_weight ?? 0) + 1;
      }
      if (nutrients.kcal === null) {
        counts.no_kcal = (counts.no_kcal ?? 0) + 1;
      }
      if (names.divided) {
        counts.names_divided = (counts.names_divided ?? 0) + 1;
      }

      yield {
        food_key: `indb:${lowerCode}`,
        name: names.name,
        aliases: names.aliases,
        brand: null,
        rank: null,
        nutrients,
        serving_weights: weight === null ? [] : [weight],
        flags,
        blocked: false,
      };
    }
  }

  counts(): ImportCounts {
    return {...this.resultCounts};
  }
}
