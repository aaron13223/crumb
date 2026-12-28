/** @fileoverview Loader for the hand-checked lists of whole food names. */
import fs from 'node:fs';
import YAML from 'yaml';
import {z} from 'zod';

const nameListSchema = z
  .array(z.string().trim().min(1))
  .min(1)
  .refine(
    names =>
      new Set(names.map(name => name.toLowerCase())).size === names.length,
    {
      message: 'A name is listed more than once.',
    },
  );

/** Reads and validates `known_zero.yaml` or `dry_staples.yaml`. */
export function loadNameList(file: string): readonly string[] {
  const data: unknown = YAML.parse(fs.readFileSync(file, 'utf8'));
  return nameListSchema.parse(data);
}
