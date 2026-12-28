/**
 * @fileoverview Imports a food file: one JSON object for each food, one food
 * on each line. A person can change any food database into this format.
 */
import fs from 'node:fs';
import {StringDecoder} from 'node:string_decoder';
import {z} from 'zod';
import type {
  CatalogFood,
  CatalogImporter,
  ImportCounts,
  InputFile,
} from '../../core/contracts/catalog.ts';
import {
  catalogKeySchema,
  nameSchema,
  nutrientsInputSchema,
  servingWeightSchema,
} from '../../schemas/common.ts';
import {
  unknownNutrients,
  withNutrients,
} from '../../core/nutrition/nutrients.ts';

const CHUNK_BYTES = 1 << 20;
// SQLite INTEGER is a signed 64-bit value. A JavaScript number in this range can
// become an SQLite integer without a later write error.
const SQLITE_INT_LIMIT = 2 ** 63;

function isSqliteInteger(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value > -SQLITE_INT_LIMIT &&
    value < SQLITE_INT_LIMIT
  );
}

/** Schema of one line of a food file. Nutrients are for 100 g. */
export const foodFileLineSchema = z
  .object({
    food_key: catalogKeySchema,
    name: z.string().trim().min(1),
    aliases: z.array(z.string().trim().min(1)).default([]),
    brand: nameSchema.nullable().default(null),
    rank: z
      .number()
      .refine(isSqliteInteger, {
        message: 'rank must be a whole number that SQLite can hold, or null.',
      })
      .nullable()
      .default(null),
    nutrients: nutrientsInputSchema.strict().default({}),
    serving_weights: z
      .array(servingWeightSchema.extend({unit: z.string().trim().min(1)}))
      .default([]),
    flags: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).default([]),
    blocked: z.boolean().default(false),
  })
  .strict();

function* linesOf(file: string): Iterable<string> {
  const handle = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(CHUNK_BYTES);
    const decoder = new StringDecoder('utf8');
    let rest = '';
    let size = fs.readSync(handle, buffer);
    while (size > 0) {
      const lines = (rest + decoder.write(buffer.subarray(0, size))).split(
        '\n',
      );
      rest = lines.pop() ?? '';
      yield* lines;
      size = fs.readSync(handle, buffer);
    }
    yield rest + decoder.end();
  } finally {
    fs.closeSync(handle);
  }
}

function sourceOf(foodKey: string): string {
  return foodKey.slice(0, foodKey.indexOf(':'));
}

/** Imports one food file. All its food keys must have the same prefix. */
export class FoodFileImporter implements CatalogImporter {
  readonly source: string;
  private readonly file: string;
  private resultCounts: ImportCounts = {foods: 0, blocked: 0, no_kcal: 0};

  constructor(file: string) {
    this.file = file;
    this.source = sourceOf(this.firstFood().food_key);
  }

  *foods(): Iterable<CatalogFood> {
    const counts = {foods: 0, blocked: 0, no_kcal: 0};
    const seen = new Set<string>();
    for (const {food, line} of this.read()) {
      if (sourceOf(food.food_key) !== this.source) {
        throw this.lineError(
          line,
          `food_key must start with "${this.source}:"`,
        );
      }
      if (seen.has(food.food_key)) {
        throw this.lineError(line, `${food.food_key} is in the file two times`);
      }
      seen.add(food.food_key);
      counts.foods++;
      if (food.blocked) counts.blocked++;
      if (food.nutrients.kcal === null) counts.no_kcal++;
      yield food;
    }
    this.resultCounts = counts;
  }

  inputFiles(): readonly InputFile[] {
    return [{name: 'foods.jsonl', path: this.file}];
  }

  counts(): ImportCounts {
    return {...this.resultCounts};
  }

  private firstFood(): CatalogFood {
    for (const {food} of this.read()) return food;
    throw new Error(`The food file ${this.file} has no foods.`);
  }

  private *read(): Iterable<{food: CatalogFood; line: number}> {
    let line = 0;
    for (const text of linesOf(this.file)) {
      line++;
      if (text.trim() === '') continue;
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        throw this.lineError(line, 'the line is not JSON');
      }
      const parsed = foodFileLineSchema.safeParse(value);
      if (!parsed.success) {
        throw this.lineError(line, z.prettifyError(parsed.error));
      }
      const {nutrients, ...food} = parsed.data;
      yield {
        food: {
          ...food,
          nutrients: withNutrients(unknownNutrients(), nutrients),
        },
        line,
      };
    }
  }

  private lineError(line: number, problem: string): Error {
    return new Error(
      `Line ${line} of ${this.file} is not correct: ${problem}.`,
    );
  }
}
