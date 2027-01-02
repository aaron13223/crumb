/** @fileoverview How unit names are compared, and the units of weight. */
import {normalizeText, singular, wordsOf} from '../text/normalize.ts';

/** Other spellings of the units that Crumb knows. */
export const UNIT_ALIASES: Readonly<Record<string, string>> = {
  g: 'g',
  gm: 'g',
  gms: 'g',
  gram: 'g',
  kg: 'kg',
  kilogram: 'kg',
  ml: 'ml',
  millilitre: 'ml',
  milliliter: 'ml',
  l: 'l',
  litre: 'l',
  liter: 'l',
  tsp: 'tsp',
  teaspoon: 'tsp',
  tbsp: 'tbsp',
  tablespoon: 'tbsp',
  pc: 'piece',
  pcs: 'piece',
  piece: 'piece',
  serve: 'serving',
};

/** One spelling for each unit: "Grams" and "g" are the same unit. */
export function canonicalUnit(unit: string): string {
  return wordsOf(normalizeText(unit))
    .map(word => {
      const plain = singular(word);
      return UNIT_ALIASES[plain] ?? plain;
    })
    .join(' ');
}

/** The grams of one unit of weight. `null` for a unit that is not a weight. */
export function gramsOfWeightUnit(unit: string | null): number | null {
  if (unit === null) return null;
  const key = canonicalUnit(unit);
  if (key === 'g') return 1;
  return key === 'kg' ? 1000 : null;
}

/** True for g, kg, ml and l. Without an amount, they do not mean one. */
export function isMeasuredUnit(unit: string | null): boolean {
  return unit !== null && ['g', 'kg', 'ml', 'l'].includes(canonicalUnit(unit));
}
