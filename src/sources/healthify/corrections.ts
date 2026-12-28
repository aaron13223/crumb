/** @fileoverview Reviewed corrections for HealthifyMe foods. */
import fs from 'node:fs';
import YAML from 'yaml';
import {z} from 'zod';

/** Corrected per-100 g nutrient values for one food. */
export interface CorrectionValues {
  readonly kcal?: number;
  readonly protein_g?: number;
  readonly carbs_g?: number;
  readonly fat_g?: number;
  readonly fibre_g?: number;
  readonly sugar_g?: number;
  readonly sodium_mg?: number;
}

/** One reviewed change to a food: block it, replace nutrients or drop names. */
export interface Correction {
  readonly reason: string;
  readonly block?: true;
  readonly values?: CorrectionValues;
  readonly remove_names?: readonly string[];
}

/** Reviewed corrections, keyed by a food key such as `hme:900001`. */
export interface Corrections {
  readonly [foodKey: string]: Correction;
}

const correctionValuesSchema = z
  .object({
    kcal: z.number().nonnegative().optional(),
    protein_g: z.number().nonnegative().optional(),
    carbs_g: z.number().nonnegative().optional(),
    fat_g: z.number().nonnegative().optional(),
    fibre_g: z.number().nonnegative().optional(),
    sugar_g: z.number().nonnegative().optional(),
    sodium_mg: z.number().nonnegative().optional(),
  })
  .strict();

const correctionSchema = z
  .object({
    reason: z.string().trim().min(1),
    block: z.literal(true).optional(),
    values: correctionValuesSchema.optional(),
    remove_names: z.array(z.string().trim().min(1)).min(1).optional(),
  })
  .strict()
  .refine(
    entry =>
      Number(entry.block === true) +
        Number(entry.values !== undefined) +
        Number(entry.remove_names !== undefined) ===
      1,
    {message: 'Use exactly one of block, values or remove_names.'},
  );

const correctionsSchema = z.record(
  z.string().regex(/^hme:\d+$/),
  correctionSchema,
);

/** Reads and validates `corrections.yaml`. */
export function loadCorrections(file: string): Corrections {
  const data: unknown = YAML.parse(fs.readFileSync(file, 'utf8'));
  return correctionsSchema.parse(data);
}
