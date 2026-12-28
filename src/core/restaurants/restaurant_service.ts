/** @fileoverview SQLite-backed restaurant menus and menu search. */
import type Database from 'better-sqlite3';
import {NUTRIENT_KEYS} from '../../schemas/common.ts';
import type {FoodKind, Nutrients} from '../../schemas/common.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import {SOURCE_KINDS} from '../../schemas/restaurants.ts';
import type {
  MenuFile,
  MenuItem,
  MenuSizeInput,
  MenuSource,
  SaveMenuItemInput,
  SourceKind,
} from '../../schemas/restaurants.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {FindQuery} from '../contracts/food_lookup.ts';
import type {ListQuery, Page, RestaurantService} from '../contracts/items.ts';
import {listTextMatches, similarity} from '../text/match.ts';
import {normalizeText, slugify, wordsOf} from '../text/normalize.ts';

const TYPO_MIN_SIMILARITY = 0.45;

interface RestaurantRow {
  readonly id: number;
  readonly slug: string;
  readonly name: string;
}

interface ItemRow {
  readonly id: number;
  readonly slug: string;
  readonly name: string;
  readonly category: string | null;
  readonly allergens: string | null;
  readonly active: number;
}

interface ExistingSizeRow {
  readonly id: number;
  readonly slug: string;
  readonly label: string;
  readonly is_default: number;
  readonly grams: number | null;
  readonly ml: number | null;
  readonly kcal: number | null;
  readonly protein_g: number | null;
  readonly carbs_g: number | null;
  readonly fat_g: number | null;
  readonly fibre_g: number | null;
  readonly sugar_g: number | null;
  readonly sodium_mg: number | null;
  readonly price_inr: number | null;
  readonly source_id: number;
}

interface AliasRow {
  readonly alias: string;
}

interface AliasOwnerRow {
  readonly restaurant_id: number;
  readonly name: string;
}

interface IdRow {
  readonly id: number;
}

interface FoodFieldsRow {
  readonly food_key: string;
  readonly restaurant: string;
  readonly item: string;
  readonly size: string;
  readonly grams: number | null;
  readonly kcal: number | null;
  readonly protein_g: number | null;
  readonly carbs_g: number | null;
  readonly fat_g: number | null;
  readonly fibre_g: number | null;
  readonly sugar_g: number | null;
  readonly sodium_mg: number | null;
  readonly source_kind: string;
  readonly url: string | null;
  readonly checked_on: string;
}

interface MenuFoodRow extends FoodFieldsRow {
  readonly is_default: number;
  readonly ml: number | null;
}

interface GetMenuFoodRow extends MenuFoodRow {
  readonly item_id: number;
  readonly active: number;
  readonly size_count: number;
}

interface MenuItemDetailRow {
  readonly id: number;
  readonly slug: string;
  readonly name: string;
  readonly category: string | null;
  readonly allergens: string | null;
  readonly active: number;
  readonly restaurant_id: number;
  readonly restaurant_slug: string;
  readonly restaurant_name: string;
}

interface MenuItemSizeRow {
  readonly slug: string;
  readonly label: string;
  readonly is_default: number;
  readonly grams: number | null;
  readonly ml: number | null;
  readonly kcal: number | null;
  readonly protein_g: number | null;
  readonly carbs_g: number | null;
  readonly fat_g: number | null;
  readonly fibre_g: number | null;
  readonly sugar_g: number | null;
  readonly sodium_mg: number | null;
  readonly price_inr: number | null;
  readonly source_kind: string;
  readonly url: string | null;
  readonly checked_on: string;
}

interface SearchItemRow {
  readonly item_id: string;
}

interface ItemSearchRow {
  readonly restaurant_id: number;
  readonly restaurant_slug: string;
  readonly restaurant_name: string;
  readonly item_slug: string;
  readonly item_name: string;
  readonly category: string | null;
}

interface ListItemRow {
  readonly id: number;
  readonly restaurant_id: number;
  readonly restaurant_name: string;
  readonly item_name: string;
  readonly category: string | null;
}

interface SourceIdRow {
  readonly id: number;
}

interface MenuIdParts {
  readonly restaurant: string;
  readonly item: string;
  readonly size: string | null;
}

interface ScoredSize {
  readonly row: MenuFoodRow;
  readonly hits: number;
  readonly index: number;
}

function hasNewNutrients(nutrients: MenuSizeInput['nutrients']): boolean {
  return (
    nutrients !== undefined &&
    NUTRIENT_KEYS.some(key => nutrients[key] !== undefined)
  );
}

function requireSlug(
  explicit: string | undefined,
  text: string,
  what: string,
): string {
  const value = explicit ?? slugify(text);
  if (value === '') {
    throw new CrumbError(
      'invalid_input',
      `The ${what} name "${text}" has no slug. ` +
        'Give a name with letters or numbers, or send a slug.',
    );
  }
  if (!/^[a-z0-9-]+$/.test(value)) {
    throw new CrumbError(
      'invalid_input',
      `The ${what} slug must use only lowercase letters, numbers and hyphens.`,
    );
  }
  return value;
}

function sourceKindOf(value: string): SourceKind {
  const kind = SOURCE_KINDS.find(candidate => candidate === value);
  if (kind === undefined) {
    throw new Error(`Unknown source kind in restaurants.db: ${value}`);
  }
  return kind;
}

function sourceNote(
  kind: string,
  url: string | null,
  checkedOn: string,
): string {
  const parts = [kind];
  if (url !== null && url !== '') parts.push(url);
  parts.push(checkedOn);
  return parts.join(' ');
}

function nutrientsFromRow(row: FoodFieldsRow): Nutrients {
  return {
    kcal: row.kcal,
    protein_g: row.protein_g,
    carbs_g: row.carbs_g,
    fat_g: row.fat_g,
    fibre_g: row.fibre_g,
    sugar_g: row.sugar_g,
    sodium_mg: row.sodium_mg,
    micros: {},
  };
}

function uniqueAliases(primary: string, aliases: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const alias of [primary, ...aliases]) {
    const key = alias.toLowerCase();
    if (alias === '' || seen.has(key)) continue;
    seen.add(key);
    result.push(alias);
  }
  return result;
}

function foodItemFromRow(
  row: FoodFieldsRow,
  aliases: readonly string[],
  sizeCount: number,
  deleted: boolean,
): FoodItem {
  return {
    food_key: row.food_key,
    kind: 'menu',
    name: sizeCount > 1 ? `${row.item} (${row.size})` : row.item,
    aliases: [...aliases],
    brand: row.restaurant,
    basis: 'per_serving',
    serving_grams: row.grams,
    nutrients: nutrientsFromRow(row),
    serving_weights: [],
    estimate: row.source_kind === 'estimate',
    flags: deleted ? ['deleted'] : [],
    source_note: sourceNote(row.source_kind, row.url, row.checked_on),
  };
}

function parseMenuId(id: string): MenuIdParts | null {
  if (!id.startsWith('menu:')) return null;
  const parts = id.slice('menu:'.length).split('/');
  if (parts.length !== 2 && parts.length !== 3) return null;
  const restaurant = parts[0];
  const item = parts[1];
  if (restaurant === undefined || item === undefined) return null;
  if (restaurant === '' || item === '') return null;
  if (parts.length === 3) {
    const size = parts[2];
    if (size === undefined || size === '') return null;
    return {restaurant, item, size};
  }
  return {restaurant, item, size: null};
}

function parseFoodKey(
  foodKey: string,
): {restaurant: string; item: string; size: string} | null {
  const parts = parseMenuId(foodKey);
  if (parts === null || parts.size === null) return null;
  return {restaurant: parts.restaurant, item: parts.item, size: parts.size};
}

function itemKeyOf(foodKey: string): string {
  const index = foodKey.lastIndexOf('/');
  return index < 0 ? foodKey : foodKey.slice(0, index);
}

function quoteFtsTerm(term: string): string {
  return `"${term.replaceAll('"', '""').replaceAll('\0', '')}"`;
}

function buildFtsQuery(query: FindQuery): string | null {
  const groups =
    query.wordGroups.length > 0
      ? query.wordGroups
      : wordsOf(normalizeText(query.text)).map(word => [word]);
  if (groups.length === 0) return null;
  const clauses: string[] = [];
  for (const group of groups) {
    const terms: string[] = [];
    for (const term of group) {
      const cleaned = term.replaceAll('\0', '');
      if (cleaned.trim() !== '') terms.push(quoteFtsTerm(cleaned));
    }
    if (terms.length === 0) return null;
    clauses.push(`(${terms.join(' OR ')})`);
  }
  return clauses.join(' AND ');
}

function requestWordSet(query: FindQuery): Set<string> {
  const words = new Set(wordsOf(normalizeText(query.text)));
  for (const group of query.wordGroups) {
    for (const term of group) {
      for (const word of wordsOf(normalizeText(term))) words.add(word);
    }
  }
  return words;
}

function sizeHits(row: MenuFoodRow, requestWords: ReadonlySet<string>): number {
  let hits = 0;
  for (const word of wordsOf(normalizeText(row.size))) {
    if (requestWords.has(word)) hits++;
  }
  return hits;
}

function orderSizeRows(
  rows: readonly MenuFoodRow[],
  requestWords: ReadonlySet<string>,
): MenuFoodRow[] {
  const scored: ScoredSize[] = rows.map((row, index) => ({
    row,
    index,
    hits: sizeHits(row, requestWords),
  }));
  const maxHits = scored.reduce((max, item) => Math.max(max, item.hits), 0);
  if (maxHits > 0) {
    return scored
      .filter(item => item.hits > 0)
      .sort(
        (left, right) =>
          right.hits - left.hits ||
          right.row.is_default - left.row.is_default ||
          left.index - right.index,
      )
      .map(item => item.row);
  }
  return scored
    .sort(
      (left, right) =>
        right.row.is_default - left.row.is_default || left.index - right.index,
    )
    .map(item => item.row);
}

function groupMenuFoodRows(
  rows: readonly MenuFoodRow[],
): Map<string, MenuFoodRow[]> {
  const groups = new Map<string, MenuFoodRow[]>();
  for (const row of rows) {
    const key = itemKeyOf(row.food_key);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [row]);
    else group.push(row);
  }
  return groups;
}

function pickNumber(
  current: number | null,
  next: number | null | undefined,
): number | null {
  return next === undefined ? current : next;
}

/** Restaurant menu service over an open, migrated `restaurants.db`. */
export class SqliteRestaurantService implements RestaurantService {
  readonly kinds: readonly FoodKind[] = ['menu'];
  private readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  saveMenuItem(input: SaveMenuItemInput, today: string): MenuItem {
    return this.db.transaction(() => this.writeMenuItem(input, today))();
  }

  importMenu(file: MenuFile, today: string): MenuItem[] {
    return this.db.transaction(() => {
      const saved: MenuItem[] = [];
      for (const item of file.items) {
        const sizes = item.sizes.map(size => {
          if (size.source !== undefined || file.source === undefined) {
            return size;
          }
          return {...size, source: file.source};
        });
        const input: SaveMenuItemInput = {
          ...item,
          restaurant: file.restaurant,
          sizes,
        };
        saved.push(this.writeMenuItem(input, today));
      }
      return saved;
    })();
  }

  get(foodKey: string): FoodItem | null {
    const parsed = parseFoodKey(foodKey);
    if (parsed === null) return null;
    const row = this.db
      .prepare(
        `SELECT z.grams, z.ml, z.is_default, z.kcal, z.protein_g, z.carbs_g,
           z.fat_g, z.fibre_g, z.sugar_g, z.sodium_mg, s.kind AS source_kind,
           s.url, s.checked_on, i.id AS item_id, i.active, i.name AS item,
           r.name AS restaurant, z.label AS size,
           'menu:' || r.slug || '/' || i.slug || '/' || z.slug AS food_key,
           (SELECT COUNT(*) FROM menu_sizes z2 WHERE z2.item_id = i.id)
             AS size_count
         FROM restaurants r
         JOIN menu_items i ON i.restaurant_id = r.id
         JOIN menu_sizes z ON z.item_id = i.id
         JOIN sources s ON s.id = z.source_id
         WHERE r.slug = ? AND i.slug = ? AND z.slug = ?`,
      )
      .get(parsed.restaurant, parsed.item, parsed.size) as
      GetMenuFoodRow | undefined;
    if (row === undefined) return null;
    const aliases = uniqueAliases(row.item, this.itemAliases(row.item_id));
    return foodItemFromRow(row, aliases, row.size_count, row.active === 0);
  }

  find(query: FindQuery): FoodItem[] {
    if (query.limit <= 0) return [];
    const rows = this.db
      .prepare(
        `SELECT food_key, restaurant, item, size, is_default, grams, ml, kcal,
           protein_g, carbs_g, fat_g, fibre_g, sugar_g, sodium_mg,
           source_kind, url, checked_on
         FROM menu_foods
         ORDER BY food_key`,
      )
      .all() as MenuFoodRow[];
    const groups = groupMenuFoodRows(rows);
    const requestWords = requestWordSet(query);
    let orderedGroups: MenuFoodRow[][];
    if (query.mode === 'words') {
      const expression = buildFtsQuery(query);
      if (expression === null) return [];
      const matches = this.db
        .prepare(
          `SELECT item_id FROM menu_search
           WHERE menu_search MATCH ?
           ORDER BY bm25(menu_search)`,
        )
        .all(expression) as SearchItemRow[];
      orderedGroups = [];
      for (const match of matches) {
        const group = groups.get(match.item_id);
        if (group !== undefined) orderedGroups.push(group);
      }
    } else {
      const queryText = normalizeText(query.text);
      const scored: Array<{
        rows: MenuFoodRow[];
        score: number;
        itemName: string;
      }> = [];
      for (const group of groups.values()) {
        const first = group[0];
        if (first === undefined) continue;
        const score = Math.max(
          similarity(queryText, normalizeText(first.item)),
          similarity(queryText, normalizeText(first.restaurant)),
        );
        if (score >= TYPO_MIN_SIMILARITY) {
          scored.push({rows: group, score, itemName: first.item});
        }
      }
      scored.sort(
        (left, right) =>
          right.score - left.score ||
          left.itemName.localeCompare(right.itemName),
      );
      orderedGroups = scored.map(item => item.rows);
    }
    const results: FoodItem[] = [];
    for (const group of orderedGroups) {
      const ordered = orderSizeRows(group, requestWords);
      for (const row of ordered) {
        // `get` adds the other names, which the search uses for an exact match.
        const food = this.get(row.food_key);
        if (food !== null) results.push(food);
        if (results.length >= query.limit) return results;
      }
    }
    return results;
  }

  view(id: string): MenuItem {
    const parsed = parseMenuId(id);
    if (parsed === null) {
      throw new CrumbError('not_found', `Menu item "${id}" was not found.`);
    }
    const item = this.findItemBySlugs(parsed.restaurant, parsed.item);
    if (item === undefined) {
      throw new CrumbError('not_found', `Menu item "${id}" was not found.`);
    }
    if (parsed.size !== null) {
      const size = this.db
        .prepare(
          'SELECT 1 AS found FROM menu_sizes WHERE item_id = ? AND slug = ?',
        )
        .get(item.id, parsed.size) as {found: number} | undefined;
      if (size === undefined) {
        throw new CrumbError('not_found', `Menu item "${id}" was not found.`);
      }
    }
    return this.loadMenuItem(item.id);
  }

  list(query: ListQuery): Page<MenuItem> {
    const where = query.include_deleted ? '' : 'WHERE i.active = 1';
    const rows = this.db
      .prepare(
        `SELECT i.id, r.id AS restaurant_id, r.name AS restaurant_name,
           i.name AS item_name, i.category
         FROM menu_items i
         JOIN restaurants r ON r.id = i.restaurant_id
         ${where}
         ORDER BY r.name COLLATE NOCASE, i.name COLLATE NOCASE, i.id`,
      )
      .all() as ListItemRow[];
    const matched = rows.filter(row => this.matchesList(row, query.text));
    const page = matched.slice(query.offset, query.offset + query.limit);
    return {
      items: page.map(row => this.loadMenuItem(row.id)),
      total: matched.length,
    };
  }

  remove(id: string): boolean {
    return this.setItemActive(id, false);
  }

  restore(id: string): boolean {
    return this.setItemActive(id, true);
  }

  private writeMenuItem(input: SaveMenuItemInput, today: string): MenuItem {
    const {row: restaurant, changed: restaurantChanged} = this.ensureRestaurant(
      input.restaurant,
    );
    const item = this.ensureItem(restaurant, input);
    if (input.sizes.length === 0) {
      throw new CrumbError(
        'invalid_input',
        'A menu item must have at least one size.',
      );
    }
    const existingSizes = this.db
      .prepare(
        `SELECT id, slug, label, is_default, grams, ml, kcal, protein_g,
           carbs_g, fat_g, fibre_g, sugar_g, sodium_mg, price_inr, source_id
         FROM menu_sizes WHERE item_id = ?`,
      )
      .all(item.id) as ExistingSizeRow[];
    const sizeBySlug = new Map(existingSizes.map(size => [size.slug, size]));
    let explicitDefaultId: number | null = null;
    let clearedDefault = false;
    const sentSizeIds: number[] = [];
    for (const size of input.sizes) {
      const sizeSlug = requireSlug(size.slug, size.label, 'size');
      const saved = this.saveSize(
        item.id,
        sizeSlug,
        size,
        sizeBySlug.get(sizeSlug),
        today,
      );
      sizeBySlug.set(sizeSlug, saved.row);
      sentSizeIds.push(saved.row.id);
      if (size.is_default === true) {
        explicitDefaultId = saved.row.id;
      } else if (size.is_default === false && saved.wasDefault) {
        clearedDefault = true;
      }
    }
    this.applySizeDefaults(
      item.id,
      item.created,
      explicitDefaultId,
      clearedDefault,
      sentSizeIds,
    );
    if (restaurantChanged) this.reindexRestaurant(restaurant.id);
    else this.reindexItem(item.id);
    return this.loadMenuItem(item.id);
  }

  private ensureRestaurant(input: SaveMenuItemInput['restaurant']): {
    row: RestaurantRow;
    changed: boolean;
  } {
    const slug = requireSlug(input.slug, input.name, 'restaurant');
    let row = this.findRestaurantBySlug(slug);
    let changed = false;
    if (row === undefined) {
      const info = this.db
        .prepare('INSERT INTO restaurants (slug, name) VALUES (?, ?)')
        .run(slug, input.name);
      row = {id: Number(info.lastInsertRowid), slug, name: input.name};
      changed = true;
    } else if (row.name !== input.name) {
      this.db
        .prepare('UPDATE restaurants SET name = ? WHERE id = ?')
        .run(input.name, row.id);
      row = {...row, name: input.name};
      changed = true;
    }
    if (this.addRestaurantAliases(row.id, input.aliases)) changed = true;
    return {row, changed};
  }

  private ensureItem(
    restaurant: RestaurantRow,
    input: SaveMenuItemInput,
  ): {id: number; created: boolean} {
    const itemSlug = requireSlug(input.slug, input.name, 'item');
    const existing = this.findItemBySlugs(restaurant.slug, itemSlug);
    let id: number;
    let created: boolean;
    if (existing === undefined) {
      const info = this.db
        .prepare(
          `INSERT INTO menu_items
             (restaurant_id, slug, name, category, allergens, active)
           VALUES (?, ?, ?, ?, ?, 1)`,
        )
        .run(
          restaurant.id,
          itemSlug,
          input.name,
          input.category ?? null,
          input.allergens ?? null,
        );
      id = Number(info.lastInsertRowid);
      created = true;
    } else {
      id = existing.id;
      created = false;
      this.db
        .prepare(
          'UPDATE menu_items SET name = ?, category = ?, allergens = ? WHERE id = ?',
        )
        .run(
          input.name,
          input.category === undefined ? existing.category : input.category,
          input.allergens === undefined ? existing.allergens : input.allergens,
          id,
        );
    }
    if (input.aliases !== undefined) this.addItemAliases(id, input.aliases);
    return {id, created};
  }

  private saveSize(
    itemId: number,
    sizeSlug: string,
    size: MenuSizeInput,
    existing: ExistingSizeRow | undefined,
    today: string,
  ): {row: ExistingSizeRow; wasDefault: boolean} {
    const nutrientUpdate = size.nutrients;
    let newSourceId: number | null = null;
    if (size.source !== undefined) {
      newSourceId = this.getOrCreateSource(size.source);
    } else if (existing === undefined || hasNewNutrients(nutrientUpdate)) {
      newSourceId = this.getOrCreateEstimateSource(today);
    }
    if (existing === undefined) {
      const sourceId = newSourceId ?? this.getOrCreateEstimateSource(today);
      const info = this.db
        .prepare(
          `INSERT INTO menu_sizes
             (item_id, slug, label, is_default, grams, ml, kcal, protein_g,
              carbs_g, fat_g, fibre_g, sugar_g, sodium_mg, price_inr,
              source_id)
           VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          itemId,
          sizeSlug,
          size.label,
          size.grams ?? null,
          size.ml ?? null,
          nutrientUpdate?.kcal ?? null,
          nutrientUpdate?.protein_g ?? null,
          nutrientUpdate?.carbs_g ?? null,
          nutrientUpdate?.fat_g ?? null,
          nutrientUpdate?.fibre_g ?? null,
          nutrientUpdate?.sugar_g ?? null,
          nutrientUpdate?.sodium_mg ?? null,
          size.price_inr ?? null,
          sourceId,
        );
      return {
        row: {
          id: Number(info.lastInsertRowid),
          slug: sizeSlug,
          label: size.label,
          is_default: 0,
          grams: size.grams ?? null,
          ml: size.ml ?? null,
          kcal: nutrientUpdate?.kcal ?? null,
          protein_g: nutrientUpdate?.protein_g ?? null,
          carbs_g: nutrientUpdate?.carbs_g ?? null,
          fat_g: nutrientUpdate?.fat_g ?? null,
          fibre_g: nutrientUpdate?.fibre_g ?? null,
          sugar_g: nutrientUpdate?.sugar_g ?? null,
          sodium_mg: nutrientUpdate?.sodium_mg ?? null,
          price_inr: size.price_inr ?? null,
          source_id: sourceId,
        },
        wasDefault: false,
      };
    }

    const sourceId = newSourceId ?? existing.source_id;
    const grams = pickNumber(existing.grams, size.grams);
    const ml = pickNumber(existing.ml, size.ml);
    const kcal = pickNumber(existing.kcal, nutrientUpdate?.kcal);
    const protein = pickNumber(existing.protein_g, nutrientUpdate?.protein_g);
    const carbs = pickNumber(existing.carbs_g, nutrientUpdate?.carbs_g);
    const fat = pickNumber(existing.fat_g, nutrientUpdate?.fat_g);
    const fibre = pickNumber(existing.fibre_g, nutrientUpdate?.fibre_g);
    const sugar = pickNumber(existing.sugar_g, nutrientUpdate?.sugar_g);
    const sodium = pickNumber(existing.sodium_mg, nutrientUpdate?.sodium_mg);
    const price = pickNumber(existing.price_inr, size.price_inr);
    this.db
      .prepare(
        `UPDATE menu_sizes
         SET label = ?, grams = ?, ml = ?, kcal = ?, protein_g = ?,
           carbs_g = ?, fat_g = ?, fibre_g = ?, sugar_g = ?,
           sodium_mg = ?, price_inr = ?, source_id = ?
         WHERE id = ?`,
      )
      .run(
        size.label,
        grams,
        ml,
        kcal,
        protein,
        carbs,
        fat,
        fibre,
        sugar,
        sodium,
        price,
        sourceId,
        existing.id,
      );
    const isDefault = size.is_default === false ? 0 : existing.is_default;
    if (size.is_default === false) {
      this.db
        .prepare('UPDATE menu_sizes SET is_default = 0 WHERE id = ?')
        .run(existing.id);
    }
    return {
      row: {
        ...existing,
        label: size.label,
        is_default: isDefault,
        grams,
        ml,
        kcal,
        protein_g: protein,
        carbs_g: carbs,
        fat_g: fat,
        fibre_g: fibre,
        sugar_g: sugar,
        sodium_mg: sodium,
        price_inr: price,
        source_id: sourceId,
      },
      wasDefault: existing.is_default === 1,
    };
  }

  private applySizeDefaults(
    itemId: number,
    created: boolean,
    explicitDefaultId: number | null,
    clearedDefault: boolean,
    sentSizeIds: readonly number[],
  ): void {
    if (explicitDefaultId !== null) {
      this.setDefaultSize(itemId, explicitDefaultId);
      return;
    }
    if (created) {
      const firstId = sentSizeIds[0];
      if (firstId !== undefined) this.setDefaultSize(itemId, firstId);
      return;
    }
    if (clearedDefault || this.hasDefaultSize(itemId)) return;
    const first = this.db
      .prepare(
        'SELECT id FROM menu_sizes WHERE item_id = ? ORDER BY id LIMIT 1',
      )
      .get(itemId) as IdRow | undefined;
    if (first !== undefined) this.setDefaultSize(itemId, first.id);
  }

  private addRestaurantAliases(
    restaurantId: number,
    aliases: readonly string[] | undefined,
  ): boolean {
    if (aliases === undefined) return false;
    let added = false;
    const ownerQuery = this.db.prepare(
      `SELECT ra.restaurant_id, r.name
       FROM restaurant_aliases ra
       JOIN restaurants r ON r.id = ra.restaurant_id
       WHERE ra.alias = ?`,
    );
    const insert = this.db.prepare(
      'INSERT INTO restaurant_aliases (alias, restaurant_id) VALUES (?, ?)',
    );
    for (const alias of aliases) {
      const owner = ownerQuery.get(alias) as AliasOwnerRow | undefined;
      if (owner !== undefined) {
        if (Number(owner.restaurant_id) !== restaurantId) {
          throw new CrumbError(
            'slug_conflict',
            `The restaurant alias "${alias}" already belongs to ` +
              `"${owner.name}". Use another alias or update that restaurant.`,
          );
        }
        continue;
      }
      insert.run(alias, restaurantId);
      added = true;
    }
    return added;
  }

  private addItemAliases(
    itemId: number,
    aliases: readonly string[] | undefined,
  ): void {
    if (aliases === undefined) return;
    const insert = this.db.prepare(
      'INSERT OR IGNORE INTO menu_item_aliases (item_id, alias) VALUES (?, ?)',
    );
    for (const alias of aliases) insert.run(itemId, alias);
  }

  private findRestaurantBySlug(slug: string): RestaurantRow | undefined {
    return this.db
      .prepare('SELECT id, slug, name FROM restaurants WHERE slug = ?')
      .get(slug) as RestaurantRow | undefined;
  }

  private findItemBySlugs(
    restaurantSlug: string,
    itemSlug: string,
  ): ItemRow | undefined {
    return this.db
      .prepare(
        `SELECT i.id, i.slug, i.name, i.category, i.allergens, i.active
         FROM menu_items i
         JOIN restaurants r ON r.id = i.restaurant_id
         WHERE r.slug = ? AND i.slug = ?`,
      )
      .get(restaurantSlug, itemSlug) as ItemRow | undefined;
  }

  private itemAliases(itemId: number): string[] {
    const rows = this.db
      .prepare(
        'SELECT alias FROM menu_item_aliases WHERE item_id = ? ORDER BY rowid',
      )
      .all(itemId) as AliasRow[];
    return rows.map(row => row.alias);
  }

  private restaurantAliases(restaurantId: number): string[] {
    const rows = this.db
      .prepare(
        `SELECT alias FROM restaurant_aliases
         WHERE restaurant_id = ? ORDER BY rowid`,
      )
      .all(restaurantId) as AliasRow[];
    return rows.map(row => row.alias);
  }

  private getOrCreateSource(source: MenuSource): number {
    const url = source.url ?? null;
    const note = source.note ?? null;
    const existing = this.db
      .prepare(
        `SELECT id FROM sources
         WHERE kind = ? AND url IS ? AND note IS ? AND checked_on = ?`,
      )
      .get(source.kind, url, note, source.checked_on) as
      SourceIdRow | undefined;
    if (existing !== undefined) return Number(existing.id);
    const info = this.db
      .prepare(
        'INSERT INTO sources (kind, url, note, checked_on) VALUES (?, ?, ?, ?)',
      )
      .run(source.kind, url, note, source.checked_on);
    return Number(info.lastInsertRowid);
  }

  private getOrCreateEstimateSource(today: string): number {
    return this.getOrCreateSource({kind: 'estimate', checked_on: today});
  }

  private setDefaultSize(itemId: number, sizeId: number): void {
    this.db
      .prepare('UPDATE menu_sizes SET is_default = 0 WHERE item_id = ?')
      .run(itemId);
    this.db
      .prepare(
        'UPDATE menu_sizes SET is_default = 1 WHERE id = ? AND item_id = ?',
      )
      .run(sizeId, itemId);
  }

  private hasDefaultSize(itemId: number): boolean {
    const row = this.db
      .prepare(
        'SELECT 1 AS found FROM menu_sizes WHERE item_id = ? AND is_default = 1',
      )
      .get(itemId);
    return row !== undefined;
  }

  private reindexItem(itemId: number): void {
    const row = this.db
      .prepare(
        `SELECT i.id, i.slug AS item_slug, i.name AS item_name, i.category,
           r.id AS restaurant_id, r.slug AS restaurant_slug,
           r.name AS restaurant_name
         FROM menu_items i
         JOIN restaurants r ON r.id = i.restaurant_id
         WHERE i.id = ?`,
      )
      .get(itemId) as ItemSearchRow | undefined;
    if (row === undefined) return;
    const sizes = this.db
      .prepare('SELECT label FROM menu_sizes WHERE item_id = ? ORDER BY id')
      .all(itemId) as Array<{readonly label: string}>;
    const texts = [
      row.restaurant_name,
      ...this.restaurantAliases(row.restaurant_id),
      row.item_name,
      ...this.itemAliases(itemId),
      ...(row.category === null ? [] : [row.category]),
      ...sizes.map(size => size.label),
    ];
    const words = texts
      .map(normalizeText)
      .filter(text => text !== '')
      .join(' ');
    const itemKey = `menu:${row.restaurant_slug}/${row.item_slug}`;
    this.db.prepare('DELETE FROM menu_search WHERE item_id = ?').run(itemKey);
    this.db
      .prepare('INSERT INTO menu_search (item_id, words) VALUES (?, ?)')
      .run(itemKey, words);
  }

  private reindexRestaurant(restaurantId: number): void {
    const rows = this.db
      .prepare('SELECT id FROM menu_items WHERE restaurant_id = ? ORDER BY id')
      .all(restaurantId) as IdRow[];
    for (const row of rows) this.reindexItem(row.id);
  }

  private loadMenuItem(itemId: number): MenuItem {
    const item = this.db
      .prepare(
        `SELECT i.id, i.slug, i.name, i.category, i.allergens, i.active,
           r.id AS restaurant_id, r.slug AS restaurant_slug,
           r.name AS restaurant_name
         FROM menu_items i
         JOIN restaurants r ON r.id = i.restaurant_id
         WHERE i.id = ?`,
      )
      .get(itemId) as MenuItemDetailRow | undefined;
    if (item === undefined) {
      throw new CrumbError(
        'not_found',
        'The menu item was not found in restaurants.db.',
      );
    }
    const sizeRows = this.db
      .prepare(
        `SELECT z.slug, z.label, z.is_default, z.grams, z.ml, z.kcal,
           z.protein_g, z.carbs_g, z.fat_g, z.fibre_g, z.sugar_g,
           z.sodium_mg, z.price_inr, s.kind AS source_kind, s.url,
           s.checked_on
         FROM menu_sizes z
         JOIN sources s ON s.id = z.source_id
         WHERE z.item_id = ?
         ORDER BY z.id`,
      )
      .all(itemId) as MenuItemSizeRow[];
    const aliases = this.itemAliases(itemId);
    const foodAliases = uniqueAliases(item.name, aliases);
    const sizeCount = sizeRows.length;
    const deleted = item.active === 0;
    const sizes = sizeRows.map(size => {
      const foodRow: FoodFieldsRow = {
        food_key: `menu:${item.restaurant_slug}/${item.slug}/${size.slug}`,
        restaurant: item.restaurant_name,
        item: item.name,
        size: size.label,
        grams: size.grams,
        kcal: size.kcal,
        protein_g: size.protein_g,
        carbs_g: size.carbs_g,
        fat_g: size.fat_g,
        fibre_g: size.fibre_g,
        sugar_g: size.sugar_g,
        sodium_mg: size.sodium_mg,
        source_kind: size.source_kind,
        url: size.url,
        checked_on: size.checked_on,
      };
      return {
        food: foodItemFromRow(foodRow, foodAliases, sizeCount, deleted),
        label: size.label,
        is_default: size.is_default === 1,
        ml: size.ml,
        price_inr: size.price_inr,
        source_kind: sourceKindOf(size.source_kind),
        source_url: size.url,
        checked_on: size.checked_on,
      };
    });
    return {
      id: `menu:${item.restaurant_slug}/${item.slug}`,
      restaurant: item.restaurant_name,
      name: item.name,
      aliases,
      category: item.category,
      allergens: item.allergens,
      active: item.active === 1,
      sizes,
    };
  }

  private matchesList(row: ListItemRow, text: string | undefined): boolean {
    if (text === undefined) return true;
    const candidates = [
      row.restaurant_name,
      row.item_name,
      row.category,
      ...this.itemAliases(row.id),
      ...this.restaurantAliases(row.restaurant_id),
    ];
    return listTextMatches(candidates, text);
  }

  private setItemActive(id: string, active: boolean): boolean {
    return this.db.transaction(() => {
      const parsed = parseMenuId(id);
      if (parsed === null) {
        throw new CrumbError('not_found', `Menu item "${id}" was not found.`);
      }
      const item = this.findItemBySlugs(parsed.restaurant, parsed.item);
      if (item === undefined) {
        throw new CrumbError('not_found', `Menu item "${id}" was not found.`);
      }
      const desired = active ? 1 : 0;
      if (item.active === desired) return false;
      this.db
        .prepare('UPDATE menu_items SET active = ? WHERE id = ?')
        .run(desired, item.id);
      this.reindexItem(item.id);
      return true;
    })();
  }
}
