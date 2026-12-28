/** @fileoverview Portion rules loaded from `data/portions.yaml`. */
import fs from 'node:fs';
import path from 'node:path';
import {parse} from 'yaml';
import {z} from 'zod';
import type {FoodItem, Portion} from '../../schemas/foods.ts';
import type {
  PortionRequest,
  PortionService,
  QueryAmount,
} from '../contracts/food_lookup.ts';
import {normalizeText, singular, wordsOf} from '../text/normalize.ts';

const PORTIONS_FILE = path.resolve(
  import.meta.dirname,
  '../../../data/portions.yaml',
);
const SIZE_WORDS = new Set(['small', 'medium', 'regular', 'large']);
const COUNTED_GUESS_UNITS = new Set(['piece', 'small', 'medium', 'large']);
const GENERIC_GUESS_UNITS = new Set(['serving', 'plate', 'pack', 'pack small']);
const LARGER_USUAL_UNITS: readonly string[] = [
  'serving',
  'plate',
  'bowl',
  'katori',
  'cup',
  'handful',
];
const SMALL_PIECE_GRAMS = 20;
const UNIT_ALIASES: Readonly<Record<string, string>> = {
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

const QUERY_NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  half: 0.5,
  quarter: 0.25,
  dozen: 12,
};
const QUERY_FILLERS = new Set(['some', 'a', 'an', 'of', 'ate']);
const QUERY_SIZE_WORDS = new Set(['large', 'big', 'small', 'medium']);

const weightMapSchema = z.record(z.string().min(1), z.number().positive());
const portionRulesSchema = z.object({
  units: weightMapSchema,
  whole: z.record(z.string().min(1), weightMapSchema).default({}),
  whole_not: z.array(z.string().min(1)).default([]),
  drinks: z.array(z.string().min(1)).default([]),
  items: z.record(z.string().min(1), weightMapSchema).default({}),
});

/** The portion weights and rules from `data/portions.yaml`. */
export interface PortionRules {
  readonly units: Readonly<Record<string, number>>;
  readonly whole: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly whole_not: readonly string[];
  readonly drinks: readonly string[];
  readonly items: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

interface WeightEntry {
  readonly unit: string;
  readonly key: string;
  readonly grams: number;
}

interface ItemRule {
  readonly words: readonly string[];
  readonly weights: readonly WeightEntry[];
}

interface WholeRule {
  readonly name: string;
  readonly words: readonly string[];
  readonly sizes: readonly WeightEntry[];
}

function phraseWords(text: string): string[] {
  return wordsOf(normalizeText(text)).map(singular);
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function withoutUnitNote(unit: string): string {
  return unit.replace(/\(.*$/, '').trim();
}

function canonicalUnit(unit: string): string {
  return wordsOf(normalizeText(unit))
    .map(word => {
      const plain = singular(word);
      return UNIT_ALIASES[plain] ?? plain;
    })
    .join(' ');
}

function unitLabel(unit: string): string {
  return wordsOf(normalizeText(unit)).map(singular).join(' ');
}

function buildWeights(
  weights: Readonly<Record<string, number>>,
): WeightEntry[] {
  const result: WeightEntry[] = [];
  const keys = new Set<string>();
  for (const [unit, grams] of Object.entries(weights)) {
    const plain = withoutUnitNote(unit);
    const key = canonicalUnit(plain);
    if (keys.has(key)) continue;
    keys.add(key);
    result.push({unit: unitLabel(plain), key, grams});
  }
  return result;
}

interface QueryAmountHit {
  readonly index: number;
  readonly amount: number;
  readonly unit?: string;
}

interface UnitHit {
  readonly start: number;
  readonly end: number;
  readonly key: string;
}

function attachedQueryAmount(
  token: string,
  unitKeys: ReadonlySet<string>,
): {amount: number; unit: string} | null {
  const match = /^(\d+(?:\.\d+)?)([a-z]+)$/.exec(token);
  if (match === null) return null;
  const amount = Number(match[1] ?? '');
  const unit = canonicalUnit(match[2] ?? '');
  if (!Number.isFinite(amount) || !unitKeys.has(unit)) return null;
  return {amount, unit};
}

function unitPhraseAt(
  tokens: readonly string[],
  start: number,
  unitKeys: ReadonlySet<string>,
  maxWords: number,
): {end: number; key: string} | null {
  for (
    let length = Math.min(maxWords, tokens.length - start);
    length >= 1;
    length--
  ) {
    const key = canonicalUnit(tokens.slice(start, start + length).join(' '));
    if (unitKeys.has(key)) return {end: start + length, key};
  }
  return null;
}

function maxUnitWords(unitKeys: ReadonlySet<string>): number {
  let max = 1;
  for (const key of unitKeys) {
    const count = key.split(' ').length;
    if (count > max) max = count;
  }
  return max;
}

/** Removes "35g protein" from the end: it describes the food, not the amount. */
function withoutNutrientNote(tokens: readonly string[]): readonly string[] {
  const text = tokens.join(' ');
  const food = text.replace(/ \d+(?:\.\d+)? ?g (?:of )?protein$/, '');
  return food === text ? tokens : food.split(' ');
}

/** Reads an amount, a unit and the remaining food words from one query. */
export function readQueryAmount(
  text: string,
  unitKeys: ReadonlySet<string>,
): QueryAmount {
  const normalized = normalizeText(text);
  const tokens = withoutNutrientNote(wordsOf(normalized));
  if (tokens.length === 0) return {text: normalized};
  const maxWords = maxUnitWords(unitKeys);
  const amountHits: QueryAmountHit[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index] ?? '';
    const attached = attachedQueryAmount(token, unitKeys);
    if (attached !== null) {
      amountHits.push({index, amount: attached.amount, unit: attached.unit});
      continue;
    }
    if (/^\d+(?:\.\d+)?$/.test(token)) {
      amountHits.push({index, amount: Number(token)});
      continue;
    }
    const wordAmount = QUERY_NUMBER_WORDS[token];
    if (wordAmount !== undefined) amountHits.push({index, amount: wordAmount});
  }
  const unitHits: UnitHit[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const unit = unitPhraseAt(tokens, index, unitKeys, maxWords);
    if (unit === null) continue;
    unitHits.push({start: index, end: unit.end, key: unit.key});
    index = unit.end - 1;
  }
  const remove = new Set<number>();
  let amount: number | undefined;
  let unit: string | undefined;
  const attachedHit = amountHits.find(hit => hit.unit !== undefined);
  if (attachedHit !== undefined) {
    amount = attachedHit.amount;
    unit = attachedHit.unit;
    remove.add(attachedHit.index);
  } else {
    for (const hit of amountHits) {
      const after = unitHits.find(
        candidate => candidate.start === hit.index + 1,
      );
      if (after === undefined) continue;
      amount = hit.amount;
      unit = after.key;
      remove.add(hit.index);
      for (let index = after.start; index < after.end; index++)
        remove.add(index);
      break;
    }
    if (amount === undefined && amountHits.length > 0) {
      const first = amountHits[0];
      if (first !== undefined) {
        amount = first.amount;
        remove.add(first.index);
      }
    }
  }
  if (amount === undefined && unit === undefined) {
    for (const hit of unitHits) {
      const before = tokens[hit.start - 1];
      const after = tokens[hit.end];
      if (
        before === 'a' ||
        before === 'an' ||
        before === 'some' ||
        after === 'of'
      ) {
        unit = hit.key;
        for (let index = hit.start; index < hit.end; index++) remove.add(index);
        break;
      }
    }
  }
  if (amount === undefined && unit === undefined && amountHits.length === 0) {
    const withoutSizes = tokens.filter(token => !QUERY_SIZE_WORDS.has(token));
    if (withoutSizes.length > 0 && withoutSizes.length < tokens.length) {
      return {text: withoutSizes.join(' ')};
    }
    if (tokens.length > 1 && tokens.includes('ate')) {
      return {text: tokens.filter(token => token !== 'ate').join(' ')};
    }
    return {text: tokens.join(' ')};
  }
  const kept: string[] = [];
  for (let index = 0; index < tokens.length; index++) {
    if (remove.has(index)) continue;
    const token = tokens[index] ?? '';
    if (QUERY_FILLERS.has(token) || QUERY_SIZE_WORDS.has(token)) continue;
    kept.push(token);
  }
  if (kept.length === 0) return {text: normalized};
  return {
    text: kept.join(' '),
    ...(amount === undefined ? {} : {amount}),
    ...(unit === undefined ? {} : {unit}),
  };
}

function buildItemRules(
  items: Readonly<Record<string, Readonly<Record<string, number>>>>,
): ItemRule[] {
  return Object.entries(items).map(([name, weights]) => ({
    words: phraseWords(name),
    weights: buildWeights(weights),
  }));
}

function buildWholeRules(
  whole: Readonly<Record<string, Readonly<Record<string, number>>>>,
): WholeRule[] {
  return Object.entries(whole)
    .map(([name, sizes]) => ({
      name: normalizeText(name),
      words: phraseWords(name),
      sizes: buildWeights(sizes).sort(
        (a, b) =>
          b.key.split(' ').length - a.key.split(' ').length ||
          b.key.length - a.key.length,
      ),
    }))
    .sort((a, b) => b.words.length - a.words.length);
}

function allWordsThere(
  tokens: ReadonlySet<string>,
  words: readonly string[],
): boolean {
  return words.length > 0 && words.every(word => tokens.has(word));
}

function findWeight(
  weights: readonly WeightEntry[],
  unitKey: string,
): WeightEntry | undefined {
  const exact = weights.find(weight => weight.key === unitKey);
  if (exact !== undefined) return exact;
  const unitTokens = new Set(unitKey.split(' ').filter(Boolean));
  let best: WeightEntry | undefined;
  for (const weight of weights) {
    if (!allWordsThere(unitTokens, weight.key.split(' '))) continue;
    if (
      best === undefined ||
      weight.key.split(' ').length > best.key.split(' ').length
    ) {
      best = weight;
    }
  }
  return best;
}

function foodWeightEntries(food: FoodItem): WeightEntry[] {
  return food.serving_weights.map(weight => ({
    unit: unitLabel(withoutUnitNote(weight.unit)),
    key: canonicalUnit(withoutUnitNote(weight.unit)),
    grams: weight.grams,
  }));
}

function pickLargerUsualWeight(
  weights: readonly WeightEntry[],
): WeightEntry | undefined {
  for (const unit of LARGER_USUAL_UNITS) {
    const found = weights.find(weight => weight.key === unit);
    if (found !== undefined) return found;
  }
  return undefined;
}

function pickItemUsualWeight(
  weights: readonly WeightEntry[],
): WeightEntry | undefined {
  const first = weights[0];
  if (first === undefined) return undefined;
  if (first.key !== 'piece' || first.grams >= SMALL_PIECE_GRAMS) return first;
  return pickLargerUsualWeight(weights) ?? first;
}

function pickWeightEntry(
  food: FoodItem,
  amount: number | undefined,
): WeightEntry | undefined {
  const explicit = foodWeightEntries(food);
  const piece = explicit.find(weight => weight.key === 'piece');
  if (piece !== undefined) {
    if (amount === undefined && piece.grams < SMALL_PIECE_GRAMS) {
      const hasServing = explicit.some(weight => weight.key === 'serving');
      const candidates =
        hasServing || food.serving_grams === null
          ? explicit
          : [
              ...explicit,
              {unit: 'serving', key: 'serving', grams: food.serving_grams},
            ];
      const larger = pickLargerUsualWeight(candidates);
      if (larger !== undefined) return larger;
    }
    return piece;
  }
  const serving = explicit.find(weight => weight.key === 'serving');
  if (serving !== undefined) return serving;
  if (food.serving_grams !== null) {
    return {unit: 'serving', key: 'serving', grams: food.serving_grams};
  }
  const medium = explicit.find(weight => weight.key === 'medium');
  if (medium !== undefined) return medium;
  return explicit[0];
}

function unknownPortion(): Portion {
  return {grams: null, servings: null, known: false, assumed: null};
}

function isLastNameWord(foodName: string, unitKey: string): boolean {
  const last = phraseWords(foodName.split(/[,(]/)[0] ?? '').at(-1);
  return last !== undefined && last === singular(unitKey);
}

/** Resolves amounts and units with the rules in `data/portions.yaml`. */
export class RulePortionService implements PortionService {
  private readonly units: readonly WeightEntry[];
  private readonly items: readonly ItemRule[];
  private readonly whole: readonly WholeRule[];
  private readonly wholeNot: readonly (readonly string[])[];
  private readonly drinks: readonly (readonly string[])[];
  private readonly queryUnits: ReadonlySet<string>;

  constructor(rules: PortionRules) {
    this.units = buildWeights(rules.units);
    this.items = buildItemRules(rules.items);
    this.whole = buildWholeRules(rules.whole);
    this.wholeNot = rules.whole_not
      .map(phraseWords)
      .filter(words => words.length > 0);
    this.drinks = rules.drinks
      .map(phraseWords)
      .filter(words => words.length > 0);
    const queryUnits = new Set<string>();
    for (const unit of this.units) queryUnits.add(unit.key);
    for (const key of Object.values(UNIT_ALIASES)) queryUnits.add(key);
    this.queryUnits = queryUnits;
  }

  readQuery(text: string): QueryAmount {
    return readQueryAmount(text, this.queryUnits);
  }

  resolve(request: PortionRequest): Portion {
    const {food} = request;
    const amount = request.amount;
    const unitKey =
      request.unit === undefined ? undefined : canonicalUnit(request.unit);

    if (request.grams !== undefined) {
      return this.fromGrams(food, request.grams, null);
    }

    if (unitKey === 'g' || unitKey === 'kg') {
      const grams = (amount ?? 1) * (unitKey === 'kg' ? 1000 : 1);
      return this.fromGrams(food, grams, null);
    }
    if (unitKey === 'ml' || unitKey === 'l') {
      if (food.basis !== 'per_100g') return unknownPortion();
      const grams = (amount ?? 1) * (unitKey === 'l' ? 1000 : 1);
      const assumed = unitKey === 'l' ? '1 l = 1000 g' : '1 ml = 1 g';
      return this.fromGrams(food, grams, assumed);
    }

    const restricted = food.kind === 'recipe' || food.kind === 'meal';
    const tokens = new Set([
      ...phraseWords(food.name),
      ...phraseWords(request.words ?? ''),
    ]);
    const itemRule = this.findItemRule(food);

    if (restricted) {
      if (unitKey === undefined || unitKey === 'serving') {
        return this.servingsPortion(food, amount, unitKey);
      }
      return unknownPortion();
    }

    if (
      food.basis === 'per_serving' &&
      (unitKey === undefined ||
        unitKey === 'serving' ||
        SIZE_WORDS.has(unitKey))
    ) {
      return this.servingsPortion(food, amount, unitKey);
    }

    if (unitKey !== undefined) {
      const servingWeight = this.findFoodWeightEntry(food, unitKey);
      if (servingWeight !== undefined) {
        return this.fromGrams(food, (amount ?? 1) * servingWeight.grams, null);
      }
      // "1 wrap" of a "Paneer Wrap" with values for one serving.
      if (food.basis === 'per_serving' && isLastNameWord(food.name, unitKey)) {
        return this.servingsPortion(food, amount, 'serving');
      }
    }

    const whole = this.resolveWholePizza(
      food,
      tokens,
      unitKey,
      amount,
      itemRule,
    );
    if (whole !== null) return whole;

    if (itemRule !== undefined && unitKey !== undefined) {
      const weight = findWeight(itemRule.weights, unitKey);
      if (weight !== undefined) {
        return this.fromGrams(
          food,
          (amount ?? 1) * weight.grams,
          `1 ${weight.unit} = ${weight.grams} g`,
        );
      }
    }

    if (unitKey === undefined) {
      const quantity = amount ?? 1;
      if (amount !== undefined) {
        const foodPiece = this.findFoodWeightEntry(food, 'piece');
        const itemPiece =
          itemRule === undefined
            ? undefined
            : findWeight(itemRule.weights, 'piece');
        const counted = foodPiece ?? itemPiece;
        if (counted !== undefined) {
          return this.fromGrams(
            food,
            quantity * counted.grams,
            `1 ${counted.unit} = ${counted.grams} g`,
          );
        }
        const itemUsual = itemRule?.weights[0];
        if (itemUsual !== undefined) {
          return this.fromGrams(
            food,
            quantity * itemUsual.grams,
            `1 ${itemUsual.unit} = ${itemUsual.grams} g`,
          );
        }
      } else {
        const itemUsual =
          itemRule === undefined
            ? undefined
            : pickItemUsualWeight(itemRule.weights);
        if (itemUsual !== undefined) {
          return this.fromGrams(
            food,
            itemUsual.grams,
            `1 ${itemUsual.unit} = ${itemUsual.grams} g`,
          );
        }
      }
      const servingWeight = pickWeightEntry(food, amount);
      if (servingWeight !== undefined) {
        return this.fromGrams(
          food,
          quantity * servingWeight.grams,
          `1 ${servingWeight.unit} = ${servingWeight.grams} g`,
        );
      }
      if (this.isDrink(tokens)) {
        return this.fromGrams(food, quantity * 200, '1 serve = 200 ml', false);
      }
      return unknownPortion();
    }

    if (unitKey === 'serving' && this.isDrink(tokens)) {
      return this.fromGrams(
        food,
        (amount ?? 1) * 200,
        '1 serve = 200 ml',
        false,
      );
    }

    const unitRule = findWeight(this.units, unitKey);
    if (unitRule !== undefined) {
      if (COUNTED_GUESS_UNITS.has(unitRule.key)) return unknownPortion();
      const grams = (amount ?? 1) * unitRule.grams;
      return this.fromGrams(
        food,
        grams,
        `1 ${unitRule.unit} = ${unitRule.grams} g`,
        !GENERIC_GUESS_UNITS.has(unitRule.key),
      );
    }
    return unknownPortion();
  }

  private servingsPortion(
    food: FoodItem,
    amount: number | undefined,
    unitKey: string | undefined,
  ): Portion {
    const servings = amount ?? 1;
    const grams =
      food.serving_grams === null ? null : servings * food.serving_grams;
    const assumed =
      unitKey === undefined && amount === undefined
        ? food.serving_grams === null
          ? '1 serving'
          : `1 serving = ${food.serving_grams} g`
        : null;
    return {grams, servings, known: true, assumed};
  }

  private findFoodWeightEntry(
    food: FoodItem,
    unitKey: string,
  ): WeightEntry | undefined {
    const fromList =
      food.serving_weights.find(w => canonicalUnit(w.unit) === unitKey) ??
      food.serving_weights.find(
        w => canonicalUnit(withoutUnitNote(w.unit)) === unitKey,
      );
    if (fromList !== undefined) {
      return {
        unit: unitLabel(fromList.unit),
        key: canonicalUnit(fromList.unit),
        grams: fromList.grams,
      };
    }
    if (unitKey === 'serving' && food.serving_grams !== null) {
      return {unit: 'serving', key: 'serving', grams: food.serving_grams};
    }
    return undefined;
  }

  private fromGrams(
    food: FoodItem,
    grams: number,
    assumed: string | null,
    known = true,
  ): Portion {
    if (food.basis !== 'per_serving') {
      return {grams, servings: null, known, assumed};
    }
    const servings =
      food.serving_grams === null ? null : grams / food.serving_grams;
    return {grams, servings, known, assumed};
  }

  private findItemRule(food: FoodItem): ItemRule | undefined {
    return (
      this.findNameItemRule(food.name) ?? this.findAliasItemRule(food.aliases)
    );
  }

  /**
   * The longest rule whose words end the food name before a comma: "Paneer
   * Paratha" is a paratha, but "Egg Curry" is not an egg.
   */
  private findNameItemRule(foodName: string): ItemRule | undefined {
    const head = phraseWords(foodName.split(/[,(]/)[0] ?? '');
    return this.items
      .filter(item =>
        allWordsThere(new Set(head.slice(-item.words.length)), item.words),
      )
      .sort((a, b) => b.words.length - a.words.length)[0];
  }

  /** Gets a rule when its full name is one other name of the food. */
  private findAliasItemRule(aliases: readonly string[]): ItemRule | undefined {
    for (const alias of aliases) {
      const words = phraseWords(alias);
      if (words.length === 0) continue;
      const match = this.items.find(
        item =>
          item.words.length === words.length &&
          item.words.every((word, index) => word === words[index]),
      );
      if (match !== undefined) return match;
    }
    return undefined;
  }

  private findItemLike(words: readonly string[]): ItemRule | undefined {
    return this.items.find(
      item =>
        item.words.length === words.length &&
        item.words.every(word => words.includes(word)),
    );
  }

  private isDrink(tokens: ReadonlySet<string>): boolean {
    return this.drinks.some(phrase => {
      if (allWordsThere(tokens, phrase)) return true;
      if (phrase.length !== 1) return false;
      const word = phrase[0];
      if (word === undefined) return false;
      return [...tokens].some(token => token.endsWith(word));
    });
  }

  private resolveWholePizza(
    food: FoodItem,
    tokens: ReadonlySet<string>,
    unitKey: string | undefined,
    amount: number | undefined,
    itemRule: ItemRule | undefined,
  ): Portion | null {
    const whole = this.whole.find(rule => allWordsThere(tokens, rule.words));
    if (whole === undefined) return null;
    if (this.wholeNot.some(words => allWordsThere(tokens, words))) return null;
    const quantity = amount ?? 1;
    const wholeItem = itemRule ?? this.findItemLike(whole.words);
    if (unitKey === 'slice') {
      const slice = this.findSliceWeight(food, wholeItem);
      if (slice === undefined) return null;
      return this.fromGrams(
        food,
        quantity * slice.grams,
        `1 ${slice.unit} = ${slice.grams} g`,
      );
    }
    if (unitKey === 'piece' && quantity >= 2) {
      const slice = this.findSliceWeight(food, wholeItem);
      if (slice === undefined) return null;
      return this.fromGrams(
        food,
        quantity * slice.grams,
        `1 ${slice.unit} = ${slice.grams} g`,
      );
    }
    const sizeByUnit =
      unitKey !== undefined && whole.sizes.some(size => size.key === unitKey);
    const allowed =
      unitKey === undefined ||
      unitKey === 'piece' ||
      unitKey === 'size' ||
      unitKey === 'whole' ||
      sizeByUnit;
    if (!allowed) return null;
    const size = sizeByUnit
      ? whole.sizes.find(entry => entry.key === unitKey)
      : whole.sizes.find(entry => allWordsThere(tokens, entry.key.split(' ')));
    if (size === undefined) return null;
    return this.fromGrams(
      food,
      quantity * size.grams,
      `1 ${size.unit} ${whole.name} = ${size.grams} g`,
    );
  }

  private findSliceWeight(
    food: FoodItem,
    itemRule: ItemRule | undefined,
  ): WeightEntry | undefined {
    const fromFood = food.serving_weights.find(
      weight => canonicalUnit(weight.unit) === 'slice',
    );
    if (fromFood !== undefined) {
      return {
        unit: unitLabel(fromFood.unit),
        key: 'slice',
        grams: fromFood.grams,
      };
    }
    if (itemRule !== undefined) {
      const fromItem = findWeight(itemRule.weights, 'slice');
      if (fromItem !== undefined) return fromItem;
    }
    return findWeight(this.units, 'slice');
  }
}

/** Loads and checks `data/portions.yaml`, or the given file. */
export function loadPortionRules(file?: string): PortionRules {
  const raw: unknown = parse(fs.readFileSync(file ?? PORTIONS_FILE, 'utf8'));
  return portionRulesSchema.parse(raw);
}
