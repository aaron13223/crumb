/** @fileoverview Finds foods in the log itself, also entries without a food key. */
import type Database from 'better-sqlite3';
import {isCatalogKey} from '../../schemas/common.ts';
import type {FoodItem, PastFood, SearchFoodInput} from '../../schemas/foods.ts';
import type {
  FoodLookup,
  PastFoods,
  PortionService,
  Replacements,
  Synonyms,
} from '../contracts/food_lookup.ts';
import {compareLatestLogs} from '../history/usage.ts';
import {KNOWN_EATEN_AT, LOG_SELECT, rowNutrients} from '../log/log_rows.ts';
import type {LogRow} from '../log/log_rows.ts';
import {normalizeText, singular, wordsOf} from '../text/normalize.ts';
import {groupMatchesWords, singularWords} from './word_match.ts';

/** The past foods in one answer. */
const MAX_PAST_FOODS = 5;
/** Shorter words must be equal, because a small change makes a new word. */
const MIN_SAME_SOUND = 4;
const MIN_ONE_EDIT = 5;

const SAME_SOUND: Readonly<Record<string, string>> = {
  b: 'p',
  c: 'k',
  d: 't',
  g: 'k',
  q: 'k',
  v: 'w',
  y: 'i',
  z: 's',
};

interface EntryRow {
  readonly id: string;
  readonly name: string;
  readonly food_key: string | null;
  readonly food_day: string;
  readonly eaten_at: string | null;
  readonly log_group: string | null;
}

/** One form of the request, prepared once for all names. */
interface QueryText {
  readonly text: string;
  readonly groups: readonly (readonly string[])[];
  readonly words: readonly string[];
}

/** All entries of one food: the same key, or the same name without a key. */
interface PastGroup {
  readonly food: FoodItem | null;
  readonly names: Set<string>;
  /** One value for each logged item. An item can have more than one entry. */
  readonly uses: Set<string>;
  newest: EntryRow;
}

interface Match {
  readonly group: PastGroup;
  readonly typo: boolean;
  readonly exact: boolean;
}

/** One form for letters that sound the same: "Zottigo" and "zotiko" are equal. */
function soundOf(word: string): string {
  let result = '';
  for (const letter of word) {
    const next = SAME_SOUND[letter] ?? letter;
    if (!result.endsWith(next)) result += next;
  }
  return result;
}

/** True for one letter more, less or different, or two letters in a different order. */
function oneEditApart(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) return false;
  let start = 0;
  while (start < left.length && left[start] === right[start]) start++;
  const leftRest = left.slice(start);
  const rightRest = right.slice(start);
  if (leftRest.length === rightRest.length) {
    return (
      leftRest.slice(1) === rightRest.slice(1) ||
      (leftRest[0] === rightRest[1] &&
        leftRest[1] === rightRest[0] &&
        leftRest.slice(2) === rightRest.slice(2))
    );
  }
  return leftRest.length > rightRest.length
    ? leftRest.slice(1) === rightRest
    : leftRest === rightRest.slice(1);
}

/** True when two words are probably different spellings of one word. */
export function soundsLike(left: string, right: string): boolean {
  if (/\d/.test(left) || /\d/.test(right)) return left === right;
  if (Math.min(left.length, right.length) < MIN_SAME_SOUND) {
    return left === right;
  }
  const leftSound = soundOf(left);
  const rightSound = soundOf(right);
  if (leftSound === rightSound) return true;
  return (
    Math.min(leftSound.length, rightSound.length) >= MIN_ONE_EDIT &&
    leftSound[0] === rightSound[0] &&
    oneEditApart(leftSound, rightSound)
  );
}

function kindOf(foodKey: string): string {
  return isCatalogKey(foodKey) ? 'catalog' : (foodKey.split(':')[0] ?? '');
}

/** Reads the names and the newest entries of `log_entries` in `main.db`. */
export class SqlitePastFoods implements PastFoods {
  private readonly db: Database.Database;
  private readonly foods: FoodLookup;
  private readonly portions: PortionService;
  private readonly synonyms: Synonyms;
  private readonly replacements: Replacements;

  constructor(options: {
    db: Database.Database;
    foods: FoodLookup;
    portions: PortionService;
    synonyms: Synonyms;
    replacements: Replacements;
  }) {
    this.db = options.db;
    this.foods = options.foods;
    this.portions = options.portions;
    this.synonyms = options.synonyms;
    this.replacements = options.replacements;
  }

  find(input: SearchFoodInput): PastFood[] {
    const text = normalizeText(input.query);
    // "2 bowls soup" and "7 up": search with the amount and without it.
    const texts = [...new Set([text, this.portions.readQuery(text).text])]
      .filter(item => item !== '')
      .map(item => ({
        text: item,
        groups: this.synonyms.groups(item),
        words: wordsOf(item).map(singular),
      }));
    if (texts.length === 0) return [];
    const kinds =
      input.kinds === undefined ? null : new Set<string>(input.kinds);
    const matches: Match[] = [];
    for (const group of this.groups()) {
      if (
        kinds !== null &&
        (group.food === null || !kinds.has(kindOf(group.food.food_key)))
      ) {
        continue;
      }
      const match = this.match(group, texts);
      if (match !== null) matches.push(match);
    }
    const good = matches.filter(match => !match.typo);
    return (good.length > 0 ? good : matches)
      .sort(
        (left, right) =>
          Number(right.exact) - Number(left.exact) ||
          right.group.uses.size - left.group.uses.size ||
          compareLatestLogs(right.group.newest, left.group.newest),
      )
      .slice(0, MAX_PAST_FOODS)
      .map(match => this.toPastFood(match));
  }

  /** The foods of all live entries. */
  private groups(): Iterable<PastGroup> {
    const rows = this.db
      .prepare(
        `SELECT id, name, food_key, food_day, ${KNOWN_EATEN_AT}, log_group
         FROM log_entries
         WHERE deleted_at IS NULL
         ORDER BY rowid`,
      )
      .all() as EntryRow[];
    const foods = new Map<string, FoodItem | null>();
    const groups = new Map<string, PastGroup>();
    for (const row of rows) {
      let food: FoodItem | null = null;
      if (row.food_key !== null) {
        const known = foods.get(row.food_key);
        food = known === undefined ? this.usableFood(row.food_key) : known;
        foods.set(row.food_key, food);
      }
      const id =
        food === null ? `name ${normalizeText(row.name)}` : food.food_key;
      let group = groups.get(id);
      if (group === undefined) {
        group = {food, names: new Set(), uses: new Set(), newest: row};
        groups.set(id, group);
      }
      group.names.add(row.name);
      group.uses.add(row.log_group ?? row.id);
      if (compareLatestLogs(row, group.newest) >= 0) group.newest = row;
    }
    return groups.values();
  }

  /** The food that a new log must use, or null if it is gone. */
  private usableFood(foodKey: string): FoodItem | null {
    const food = this.foods.get(
      this.replacements.ownKeyFor(foodKey) ?? foodKey,
    );
    return food === null ||
      food.flags.includes('deleted') ||
      food.flags.includes('blocked')
      ? null
      : food;
  }

  private match(group: PastGroup, texts: readonly QueryText[]): Match | null {
    const {food} = group;
    const brand = food?.brand ?? '';
    const names = new Set([
      ...group.names,
      ...(food === null ? [] : [food.name, ...food.aliases]),
    ]);
    const exact = [...names].some(name =>
      texts.some(item => item.text === normalizeText(name)),
    );
    if (exact) return {group, typo: false, exact};
    let typo = false;
    for (const name of names) {
      const nameWords = singularWords(`${brand} ${name}`);
      for (const {groups, words: queryWords} of texts) {
        if (
          groups.length > 0 &&
          groups.every(words => groupMatchesWords(words, nameWords))
        ) {
          return {group, typo: false, exact};
        }
        typo ||= queryWords.every(word =>
          nameWords.some(other => soundsLike(word, other)),
        );
      }
    }
    return typo ? {group, typo, exact} : null;
  }

  private toPastFood(match: Match): PastFood {
    const {group} = match;
    const newest = this.db
      .prepare(`SELECT ${LOG_SELECT} FROM log_entries WHERE id = ?`)
      .get(group.newest.id) as LogRow;
    return {
      name: newest.name,
      food_key: group.food?.food_key ?? null,
      entry_id: newest.id,
      match: match.typo ? 'typo' : 'words',
      times_logged: group.uses.size,
      last_logged:
        (newest.time_assumed === 0 ? newest.eaten_at : null) ?? newest.food_day,
      amount: newest.amount,
      unit: newest.unit,
      grams: newest.grams,
      nutrients: rowNutrients(newest),
    };
  }
}
