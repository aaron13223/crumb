import {describe, expect, it} from 'vitest';
import {
  FIXED_NOW,
  FixedClock,
  foodItem,
  memoryMain,
  nutrients,
} from '../../../tests/fixtures/core.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {FoodLookup, Replacements} from '../contracts/food_lookup.ts';
import {SqliteFoodService} from './food_service.ts';

const ISO_NOW = new Date(FIXED_NOW).toISOString();
const CATALOG_KEY = 'demo:1';

class TestReplacements implements Replacements {
  private readonly db: ReturnType<typeof memoryMain>;
  private readonly forced = new Map<string, string | null>();

  constructor(db: ReturnType<typeof memoryMain>) {
    this.db = db;
  }

  ownKeyFor(catalogKey: string): string | null {
    if (this.forced.has(catalogKey)) {
      return this.forced.get(catalogKey) ?? null;
    }
    const row = this.db
      .prepare(
        `SELECT id FROM own_foods
         WHERE replaces = ? AND deleted_at IS NULL
         ORDER BY rowid LIMIT 1`,
      )
      .get(catalogKey) as {readonly id: string} | undefined;
    return row === undefined ? null : row.id;
  }

  keysOf(foodKey: string): readonly string[] {
    return [foodKey];
  }

  force(catalogKey: string, ownKey: string | null): void {
    this.forced.set(catalogKey, ownKey);
  }
}

interface SetupOptions {
  readonly foods?: FoodItem[];
  readonly lookup?: FoodLookup;
}

function setup(options: SetupOptions = {}): {
  clock: FixedClock;
  db: ReturnType<typeof memoryMain>;
  foods: FoodItem[];
  replacements: TestReplacements;
  service: SqliteFoodService;
} {
  const db = memoryMain();
  const clock = new FixedClock();
  const foods = options.foods ?? [];
  const replacements = new TestReplacements(db);
  const lookup: FoodLookup = options.lookup ?? {
    get: key => foods.find(food => food.food_key === key) ?? null,
  };
  return {
    clock,
    db,
    foods,
    replacements,
    service: new SqliteFoodService(db, clock, {foods: lookup, replacements}),
  };
}

function catalogFood(changes: Partial<FoodItem> = {}): FoodItem {
  return foodItem({
    food_key: CATALOG_KEY,
    kind: 'catalog',
    name: 'Dal',
    aliases: ['Dal', 'Lentils'],
    brand: 'Demo Brand',
    basis: 'per_100g',
    serving_grams: 150,
    nutrients: nutrients({kcal: 110, protein_g: 6, carbs_g: 15}),
    serving_weights: [{unit: 'katori', grams: 150}],
    estimate: false,
    flags: ['dry_values', 'blocked', 'deleted', 'dry_values'],
    ...changes,
  });
}

function ownFoodCount(db: ReturnType<typeof memoryMain>): number {
  const row = db.prepare('SELECT COUNT(*) AS count FROM own_foods').get() as {
    readonly count: number;
  };
  return row.count;
}

function getError(action: () => unknown): CrumbError {
  try {
    action();
  } catch (error) {
    if (error instanceof CrumbError) return error;
    throw error;
  }
  throw new Error('Expected the call to throw a CrumbError.');
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`Missing item at ${index}.`);
  return item;
}

describe('SqliteFoodService', () => {
  it('creates a food with the documented defaults', () => {
    const {service} = setup();
    const food = service.save({name: 'Poha'});
    expect(food.id).toMatch(/^own:[a-z0-9]{10}$/);
    expect(food.food_key).toBe(food.id);
    expect(food.kind).toBe('own');
    expect(food.name).toBe('Poha');
    expect(food.aliases).toEqual([]);
    expect(food.brand).toBeNull();
    expect(food.basis).toBe('per_100g');
    expect(food.serving_grams).toBeNull();
    expect(food.nutrients).toEqual({
      kcal: null,
      protein_g: null,
      carbs_g: null,
      fat_g: null,
      fibre_g: null,
      sugar_g: null,
      sodium_mg: null,
      micros: {},
    });
    expect(food.serving_weights).toEqual([]);
    expect(food.estimate).toBe(false);
    expect(food.flags).toEqual([]);
    expect(food.source_url).toBeNull();
    expect(food.source_note).toBeNull();
    expect(food.deleted).toBe(false);
    expect(food.created_at).toBe(ISO_NOW);
    expect(food.updated_at).toBe(ISO_NOW);
  });

  it('stores all create fields and rejects a missing name', () => {
    const {service} = setup();
    const food = service.save({
      name: 'Upma',
      aliases: ['Rava upma'],
      brand: 'Home',
      basis: 'per_serving',
      serving_grams: 120,
      nutrients: {
        kcal: 240,
        protein_g: 7,
        micros: {iron_mg: 2},
      },
      serving_weights: [{unit: 'bowl', grams: 150}],
      estimate: true,
      source_url: 'https://example.test/upma',
      source_note: 'family recipe',
    });
    expect(food.aliases).toEqual(['Rava upma']);
    expect(food.brand).toBe('Home');
    expect(food.basis).toBe('per_serving');
    expect(food.serving_grams).toBe(120);
    expect(food.nutrients.kcal).toBe(240);
    expect(food.nutrients.micros).toEqual({iron_mg: 2});
    expect(food.serving_weights).toEqual([{unit: 'bowl', grams: 150}]);
    expect(food.estimate).toBe(true);
    expect(food.source_url).toBe('https://example.test/upma');
    expect(food.source_note).toBe('family recipe');

    const error = getError(() => service.save({}));
    expect(error.code).toBe('invalid_input');
  });

  it('edits with absent stays, null clears and nutrients layered', () => {
    const {clock, service} = setup();
    const created = service.save({
      name: 'Poha',
      brand: 'Home',
      basis: 'per_serving',
      serving_grams: 50,
      nutrients: {kcal: 200, protein_g: 8, micros: {iron_mg: 2}},
      serving_weights: [{unit: 'katori', grams: 150}],
      estimate: true,
      source_url: 'https://example.test/poha',
      source_note: 'note',
    });
    clock.set('2026-12-28T09:00:00+05:30');
    const edited = service.save({
      id: created.id,
      brand: null,
      serving_grams: null,
      nutrients: {kcal: null, protein_g: 9, micros: {zinc_mg: 1}},
      serving_weights: [{unit: 'piece', grams: 20}],
    });
    expect(edited.id).toBe(created.id);
    expect(edited.name).toBe('Poha');
    expect(edited.brand).toBeNull();
    expect(edited.serving_grams).toBeNull();
    expect(edited.basis).toBe('per_serving');
    expect(edited.estimate).toBe(true);
    expect(edited.source_url).toBe('https://example.test/poha');
    expect(edited.source_note).toBe('note');
    expect(edited.nutrients.kcal).toBeNull();
    expect(edited.nutrients.protein_g).toBe(9);
    expect(edited.nutrients.fat_g).toBeNull();
    expect(edited.nutrients.micros).toEqual({iron_mg: 2, zinc_mg: 1});
    expect(edited.serving_weights).toEqual([{unit: 'piece', grams: 20}]);
    expect(edited.created_at).toBe(created.created_at);
    expect(edited.updated_at).toBe(
      new Date('2026-12-28T09:00:00+05:30').toISOString(),
    );
  });

  it('copies an own food with a default name and overlays changes', () => {
    const {service} = setup();
    const created = service.save({
      name: 'Dal',
      aliases: ['Lentils'],
      brand: 'Home',
      nutrients: {kcal: 100, protein_g: 6},
      serving_weights: [{unit: 'bowl', grams: 200}],
    });
    const copied = service.save({copy_from: created.id});
    expect(copied.id).not.toBe(created.id);
    expect(copied.food_key).toBe(copied.id);
    expect(copied.name).toBe('Dal (copy)');
    expect(copied.aliases).toEqual(['Lentils']);
    expect(copied.brand).toBe('Home');
    expect(copied.nutrients.kcal).toBe(100);
    expect(copied.serving_weights).toEqual([{unit: 'bowl', grams: 200}]);

    const changed = service.save({
      copy_from: created.id,
      name: 'Dal fry',
      brand: null,
      nutrients: {kcal: 140, protein_g: 7},
      serving_weights: [{unit: 'katori', grams: 100}],
    });
    expect(changed.name).toBe('Dal fry');
    expect(changed.brand).toBeNull();
    expect(changed.nutrients.kcal).toBe(140);
    expect(changed.nutrients.protein_g).toBe(7);
    expect(changed.nutrients.carbs_g).toBeNull();
    expect(changed.serving_weights).toEqual([{unit: 'katori', grams: 100}]);
    expect(service.view(created.id).name).toBe('Dal');
  });

  it('rejects a wrong ID kind and reports an unknown own food', () => {
    const {service} = setup();
    expect(getError(() => service.save({id: 'recipe:abc'})).code).toBe(
      'invalid_input',
    );
    expect(getError(() => service.view('recipe:abc')).code).toBe(
      'invalid_input',
    );
    expect(getError(() => service.remove('meal:abc')).code).toBe(
      'invalid_input',
    );
    expect(getError(() => service.restore('own:')).code).toBe('invalid_input');
    expect(getError(() => service.save({copy_from: 'recipe:abc'})).code).toBe(
      'invalid_input',
    );
    expect(getError(() => service.save({copy_from: 'own:missing'})).code).toBe(
      'not_found',
    );
    expect(getError(() => service.view('own:missing')).code).toBe('not_found');
    expect(getError(() => service.remove('own:missing')).code).toBe(
      'not_found',
    );
    expect(getError(() => service.restore('own:missing')).code).toBe(
      'not_found',
    );
    expect(
      getError(() => service.save({id: 'own:missing', name: 'x'})).code,
    ).toBe('not_found');
  });

  it('refuses edits to a deleted food and restores it', () => {
    const {clock, service} = setup();
    const food = service.save({name: 'Idli', nutrients: {kcal: 50}});
    expect(service.remove(food.id)).toBe(true);
    expect(service.remove(food.id)).toBe(false);
    expect(service.view(food.id).deleted).toBe(true);
    expect(getError(() => service.save({id: food.id, name: 'New'})).code).toBe(
      'deleted',
    );
    const providerFood = service.get(food.id);
    expect(providerFood).not.toBeNull();
    expect(providerFood?.flags).toContain('deleted');

    clock.set('2026-12-29T08:00:00+05:30');
    expect(service.restore(food.id)).toBe(true);
    expect(service.restore(food.id)).toBe(false);
    expect(service.view(food.id).deleted).toBe(false);
    const edited = service.save({id: food.id, name: 'Idli, hot'});
    expect(edited.name).toBe('Idli, hot');
    expect(service.get(food.id)?.flags).not.toContain('deleted');
  });

  it('lists by name, filters text, hides deleted and pages stably', () => {
    const {service} = setup();
    const zeta = service.save({name: 'Zeta', aliases: ['Poha']});
    const alpha = service.save({name: 'alpha', brand: 'Home'});
    const beta = service.save({name: 'Beta'});
    service.remove(beta.id);

    const live = service.list({include_deleted: false, limit: 10, offset: 0});
    expect(live.items.map(food => food.name)).toEqual(['alpha', 'Zeta']);
    expect(live.total).toBe(2);

    const withDeleted = service.list({
      include_deleted: true,
      limit: 1,
      offset: 1,
    });
    expect(withDeleted.items.map(food => food.name)).toEqual(['Beta']);
    expect(withDeleted.total).toBe(3);

    const byAlias = service.list({
      text: 'poha',
      include_deleted: false,
      limit: 10,
      offset: 0,
    });
    expect(byAlias.items.map(food => food.id)).toEqual([zeta.id]);
    expect(byAlias.total).toBe(1);

    const byBrand = service.list({
      text: 'home',
      include_deleted: false,
      limit: 10,
      offset: 0,
    });
    expect(byBrand.items.map(food => food.id)).toEqual([alpha.id]);
  });

  it('searches non-deleted foods with matchItems', () => {
    const {service} = setup();
    const live = service.save({name: 'Egg Curry', aliases: ['Masala Eggs']});
    const deleted = service.save({name: 'Omelette'});
    service.remove(deleted.id);
    expect(service.kinds).toEqual(['own']);

    const found = service.find({
      text: 'masala',
      wordGroups: [['masala']],
      mode: 'words',
      limit: 5,
    });
    expect(found.map(food => food.food_key)).toEqual([live.id]);

    const omitted = service.find({
      text: 'omelette',
      wordGroups: [['omelette']],
      mode: 'words',
      limit: 5,
    });
    expect(omitted).toEqual([]);
    expect(service.get('recipe:abc')).toBeNull();
    expect(service.get('own:missing')).toBeNull();
  });
});

describe('SqliteFoodService catalog copy', () => {
  it('copies a catalog food and removes blocked and deleted flags', () => {
    const {service} = setup({foods: [catalogFood()]});
    const copied = service.save({copy_from: CATALOG_KEY});

    expect(copied.id).toMatch(/^own:[a-z0-9]{10}$/);
    expect(copied.name).toBe('Dal (copy)');
    expect(copied.aliases).toEqual(['Lentils']);
    expect(copied.brand).toBe('Demo Brand');
    expect(copied.basis).toBe('per_100g');
    expect(copied.serving_grams).toBe(150);
    expect(copied.nutrients.kcal).toBe(110);
    expect(copied.serving_weights).toEqual([{unit: 'katori', grams: 150}]);
    expect(copied.flags).toEqual(['dry_values']);
    expect(copied.replaces).toBeNull();
    expect(copied.deleted).toBe(false);

    const item = service.get(copied.id);
    expect(item?.flags).toEqual(['dry_values']);
  });

  it('uses the catalog name when the copy replaces that food', () => {
    const {service} = setup({foods: [catalogFood()]});
    const copied = service.save({
      copy_from: CATALOG_KEY,
      replaces: CATALOG_KEY,
    });
    expect(copied.name).toBe('Dal');
    expect(copied.replaces).toBe(CATALOG_KEY);
    expect(copied.flags).toEqual(['dry_values']);
  });

  it('lets the caller change the name and clear the copied flags', () => {
    const {service} = setup({foods: [catalogFood()]});
    const copied = service.save({
      copy_from: CATALOG_KEY,
      name: 'Home dal',
      flags: [],
    });
    expect(copied.name).toBe('Home dal');
    expect(copied.flags).toEqual([]);
  });

  it('reports an unknown catalog food for copy_from', () => {
    const {service} = setup({foods: [catalogFood()]});
    const error = getError(() => service.save({copy_from: 'demo:missing'}));
    expect(error.code).toBe('not_found');
    expect(error.message).toContain('demo:missing');
  });

  it('stores the present key when an old catalog key is copied', () => {
    const present = catalogFood({food_key: 'demo:2', name: 'Dal new'});
    const lookup: FoodLookup = {
      get: key => (key === 'demo:old' ? present : null),
    };
    const {service} = setup({lookup});
    const copied = service.save({
      copy_from: 'demo:old',
      replaces: 'demo:old',
    });
    expect(copied.name).toBe('Dal new');
    expect(copied.replaces).toBe('demo:2');
  });
});

describe('SqliteFoodService flags', () => {
  it('stores flags without repeats and gives them back', () => {
    const {service} = setup();
    const food = service.save({
      name: 'Dal',
      flags: ['dry_values', 'dry_values', 'manual'],
    });
    expect(food.flags).toEqual(['dry_values', 'manual']);
    expect(service.view(food.id).flags).toEqual(['dry_values', 'manual']);
    expect(service.get(food.id)?.flags).toEqual(['dry_values', 'manual']);
  });

  it('keeps flags on an edit without flags and clears them with []', () => {
    const {service} = setup();
    const food = service.save({name: 'Dal', flags: ['dry_values']});
    const kept = service.save({id: food.id, name: 'Dal hot'});
    expect(kept.flags).toEqual(['dry_values']);
    const cleared = service.save({id: food.id, flags: []});
    expect(cleared.flags).toEqual([]);
    const changed = service.save({id: food.id, flags: ['manual']});
    expect(changed.flags).toEqual(['manual']);
  });

  it('rejects deleted and blocked flags on create, copy and edit', () => {
    const {service} = setup({foods: [catalogFood()]});
    const created = service.save({name: 'Dal'});
    for (const flag of ['deleted', 'blocked']) {
      expect(
        getError(() => service.save({name: 'New', flags: [flag]})).code,
      ).toBe('invalid_input');
      expect(
        getError(() => service.save({copy_from: CATALOG_KEY, flags: [flag]}))
          .code,
      ).toBe('invalid_input');
      expect(
        getError(() => service.save({id: created.id, flags: [flag]})).code,
      ).toBe('invalid_input');
    }
    expect(service.view(created.id).flags).toEqual([]);
  });

  it('adds deleted to a FoodItem and keeps stored flags in OwnFood', () => {
    const {service} = setup();
    const food = service.save({name: 'Dal', flags: ['dry_values']});
    service.remove(food.id);
    expect(service.view(food.id).flags).toEqual(['dry_values']);
    expect(service.get(food.id)?.flags).toEqual(['dry_values', 'deleted']);
    service.restore(food.id);
    expect(service.get(food.id)?.flags).toEqual(['dry_values']);
  });

  it('keeps a copied dry_values flag until the client sends flags []', () => {
    const {service} = setup({foods: [catalogFood()]});
    const copied = service.save({copy_from: CATALOG_KEY});
    expect(service.get(copied.id)?.flags).toEqual(['dry_values']);
    const edited = service.save({id: copied.id, name: 'Dal hot'});
    expect(edited.flags).toEqual(['dry_values']);
    const cleared = service.save({id: copied.id, flags: []});
    expect(cleared.flags).toEqual([]);
  });

  it('copies the flags of an own food but not its replaces', () => {
    const {service} = setup({foods: [catalogFood()]});
    const source = service.save({
      name: 'Dal',
      flags: ['dry_values'],
      replaces: CATALOG_KEY,
    });
    const copied = service.save({copy_from: source.id});
    expect(copied.flags).toEqual(['dry_values']);
    expect(copied.replaces).toBeNull();
    expect(copied.name).toBe('Dal (copy)');
  });
});

describe('SqliteFoodService replaces', () => {
  it('stores the present catalog key on create and allows null', () => {
    const present = catalogFood({food_key: 'demo:2'});
    const lookup: FoodLookup = {
      get: key => (key === 'demo:old' ? present : null),
    };
    const {service} = setup({lookup});
    const food = service.save({name: 'Dal', replaces: 'demo:old'});
    expect(food.replaces).toBe('demo:2');
    const plain = service.save({name: 'Plain', replaces: null});
    expect(plain.replaces).toBeNull();
  });

  it('reports an unknown replaces food as not_found', () => {
    const {service} = setup({foods: [catalogFood()]});
    const error = getError(() =>
      service.save({name: 'Dal', replaces: 'demo:missing'}),
    );
    expect(error.code).toBe('not_found');
    expect(error.message).toContain('demo:missing');
  });

  it('rejects a replaces key that is not a catalog key', () => {
    const {service} = setup();
    const own = service.save({name: 'Dal'});
    const error = getError(() =>
      service.save({name: 'Other dal', replaces: own.id}),
    );
    expect(error.code).toBe('not_found');
    expect(error.message).toContain(own.id);
  });

  it('names the other own food when a conflict comes from ownKeyFor', () => {
    const {db, service} = setup({foods: [catalogFood()]});
    const first = service.save({name: 'Other Dal', replaces: CATALOG_KEY});
    const error = getError(() =>
      service.save({name: 'Second Dal', replaces: CATALOG_KEY}),
    );
    expect(error).toBeInstanceOf(CrumbError);
    expect(error.code).toBe('invalid_input');
    expect(error.message).toContain('Other Dal');
    expect(error.message).toContain(first.id);
    expect(error.message).toContain(CATALOG_KEY);
    expect(error.message).toMatch(/edit/i);
    expect(error.message).toMatch(/delete/i);
    expect(error.message).toContain('replaces to null');
    expect(ownFoodCount(db)).toBe(1);
  });

  it('catches the unique index on create and names the other food', () => {
    const {service, replacements} = setup({foods: [catalogFood()]});
    service.save({name: 'First Dal', replaces: CATALOG_KEY});
    replacements.force(CATALOG_KEY, null);
    const error = getError(() =>
      service.save({name: 'Second Dal', replaces: CATALOG_KEY}),
    );
    expect(error).toBeInstanceOf(CrumbError);
    expect(error.message).toContain('First Dal');
    expect(error.message).toContain(CATALOG_KEY);
  });

  it('catches the unique index on edit and keeps the old row', () => {
    const {service, replacements} = setup({foods: [catalogFood()]});
    service.save({name: 'First Dal', replaces: CATALOG_KEY});
    replacements.force(CATALOG_KEY, null);
    const second = service.save({name: 'Second Dal'});
    const error = getError(() =>
      service.save({id: second.id, replaces: CATALOG_KEY}),
    );
    expect(error).toBeInstanceOf(CrumbError);
    expect(error.message).toContain('First Dal');
    expect(service.view(second.id).replaces).toBeNull();
  });

  it('edits other fields when the replaced food has left the catalog', () => {
    const foods = [catalogFood()];
    const {service} = setup({foods});
    const food = service.save({name: 'Dal', replaces: CATALOG_KEY});
    foods.splice(0, 1);
    const edited = service.save({id: food.id, name: 'Dal hot'});
    expect(edited.name).toBe('Dal hot');
    expect(edited.replaces).toBe(CATALOG_KEY);
    // A client can send the whole food back.
    const same = service.save({id: food.id, replaces: CATALOG_KEY});
    expect(same.replaces).toBe(CATALOG_KEY);
  });

  it('sets and clears replaces on edit and resolves old keys', () => {
    const present = catalogFood({food_key: 'demo:2'});
    const lookup: FoodLookup = {
      get: key => (key === 'demo:old' ? present : null),
    };
    const {service} = setup({lookup});
    const food = service.save({name: 'Dal'});
    const set = service.save({id: food.id, replaces: 'demo:old'});
    expect(set.replaces).toBe('demo:2');
    const cleared = service.save({id: food.id, replaces: null});
    expect(cleared.replaces).toBeNull();
  });

  it('reports an unknown replaces food on edit as not_found', () => {
    const {service} = setup({foods: [catalogFood()]});
    const food = service.save({name: 'Dal'});
    const error = getError(() =>
      service.save({id: food.id, replaces: 'demo:missing'}),
    );
    expect(error.code).toBe('not_found');
    expect(service.view(food.id).replaces).toBeNull();
  });

  it('checks replaces on copy and sets an explicit replaces', () => {
    const second = catalogFood({food_key: 'demo:2', name: 'Rice'});
    const {service} = setup({foods: [catalogFood(), second]});
    const first = service.save({name: 'Other Dal', replaces: CATALOG_KEY});
    const conflict = getError(() =>
      service.save({copy_from: CATALOG_KEY, replaces: CATALOG_KEY}),
    );
    expect(conflict).toBeInstanceOf(CrumbError);
    expect(conflict.message).toContain('Other Dal');
    const copied = service.save({
      copy_from: CATALOG_KEY,
      replaces: 'demo:2',
    });
    expect(copied.name).toBe('Dal');
    expect(copied.replaces).toBe('demo:2');
    expect(service.view(first.id).replaces).toBe(CATALOG_KEY);
  });
});

describe('SqliteFoodService restore conflicts', () => {
  it('gives a CrumbError when the place is taken and changes nothing', () => {
    const {service} = setup({foods: [catalogFood()]});
    const first = service.save({name: 'First Dal', replaces: CATALOG_KEY});
    service.remove(first.id);
    const second = service.save({name: 'Second Dal', replaces: CATALOG_KEY});
    const error = getError(() => service.restore(first.id));
    expect(error).toBeInstanceOf(CrumbError);
    expect(error.message).toContain('Second Dal');
    expect(error.message).toContain(CATALOG_KEY);
    expect(service.view(first.id).deleted).toBe(true);
    expect(service.view(second.id).deleted).toBe(false);
  });

  it('catches the unique index on restore and keeps the food deleted', () => {
    const {service, replacements} = setup({foods: [catalogFood()]});
    const first = service.save({name: 'First Dal', replaces: CATALOG_KEY});
    service.remove(first.id);
    const second = service.save({name: 'Second Dal', replaces: CATALOG_KEY});
    replacements.force(CATALOG_KEY, null);
    const error = getError(() => service.restore(first.id));
    expect(error).toBeInstanceOf(CrumbError);
    expect(error.message).toContain('Second Dal');
    expect(service.view(first.id).deleted).toBe(true);
    expect(service.view(second.id).deleted).toBe(false);
  });
});

interface FoodLogOptions {
  readonly logGroup?: string | null;
  readonly foodDay?: string;
  readonly eatenAt?: string | null;
}

let foodLogSequence = 0;

function addFoodLog(
  db: ReturnType<typeof memoryMain>,
  foodKey: string,
  options: FoodLogOptions = {},
): void {
  foodLogSequence++;
  db.prepare(
    `INSERT INTO log_entries
       (id, food_day, eaten_at, meal, name, source, food_key, log_group,
        created_at, updated_at)
     VALUES (?, ?, ?, 'lunch', 'Test', 'test', ?, ?, ?, ?)`,
  ).run(
    `entry:food${String(foodLogSequence).padStart(7, '0')}`,
    options.foodDay ?? '2026-12-27',
    options.eatenAt ?? null,
    foodKey,
    options.logGroup ?? null,
    '2026-12-27T00:00:00.000Z',
    '2026-12-27T00:00:00.000Z',
  );
}

describe('SqliteFoodService usage and sort', () => {
  it('fills counts and latest log on save, view and list', () => {
    const {db, service} = setup();
    const food = service.save({name: 'Dal'});
    expect(food).toMatchObject({times_logged: 0, last_logged: null});
    addFoodLog(db, food.id, {
      logGroup: 'group:g1',
      eatenAt: '2026-12-27T08:00:00+05:30',
    });
    addFoodLog(db, food.id, {
      logGroup: 'group:g1',
      eatenAt: '2026-12-27T09:00:00+05:30',
    });
    addFoodLog(db, food.id, {
      logGroup: 'group:g2',
      eatenAt: '2026-12-27T10:00:00+05:30',
    });
    const saved = service.save({id: food.id, name: 'Dal 2'});
    expect(saved).toMatchObject({
      times_logged: 2,
      last_logged: '2026-12-27T10:00:00+05:30',
    });
    expect(service.view(food.id)).toMatchObject({
      times_logged: 2,
      last_logged: '2026-12-27T10:00:00+05:30',
    });
    const page = service.list({
      include_deleted: false,
      limit: 10,
      offset: 0,
    });
    expect(at(page.items, 0)).toMatchObject({
      times_logged: 2,
      last_logged: '2026-12-27T10:00:00+05:30',
    });
  });

  it('sorts by name, newest, last_eaten and most_eaten', () => {
    const {db, service} = setup();
    const alpha = service.save({name: 'alpha'});
    const bravo = service.save({name: 'Bravo'});
    const charlie = service.save({name: 'Charlie'});
    const delta = service.save({name: 'delta'});
    const setCreated = db.prepare(
      'UPDATE own_foods SET created_at = ? WHERE id = ?',
    );
    setCreated.run('2026-12-20T00:00:00.000Z', alpha.id);
    setCreated.run('2026-12-22T00:00:00.000Z', bravo.id);
    setCreated.run('2026-12-21T00:00:00.000Z', charlie.id);
    setCreated.run('2026-12-23T00:00:00.000Z', delta.id);
    addFoodLog(db, alpha.id, {
      logGroup: 'group:a1',
      eatenAt: '2026-12-27T06:00:00Z',
    });
    addFoodLog(db, alpha.id, {
      logGroup: 'group:a2',
      foodDay: '2026-12-20',
    });
    addFoodLog(db, bravo.id, {
      logGroup: 'group:b1',
      eatenAt: '2026-12-27T10:00:00+05:30',
    });
    addFoodLog(db, charlie.id, {logGroup: 'group:c1'});
    addFoodLog(db, charlie.id, {logGroup: 'group:c2'});
    addFoodLog(db, charlie.id, {logGroup: 'group:c3', foodDay: '2026-12-28'});

    const query = {include_deleted: false, limit: 10, offset: 0};
    expect(
      service.list({...query, sort: 'name'}).items.map(food => food.name),
    ).toEqual(['alpha', 'Bravo', 'Charlie', 'delta']);
    expect(
      service.list({...query, sort: 'newest'}).items.map(food => food.name),
    ).toEqual(['delta', 'Bravo', 'Charlie', 'alpha']);
    expect(
      service.list({...query, sort: 'most_eaten'}).items.map(food => food.name),
    ).toEqual(['Charlie', 'alpha', 'Bravo', 'delta']);
    expect(
      service.list({...query, sort: 'last_eaten'}).items.map(food => food.name),
    ).toEqual(['Charlie', 'alpha', 'Bravo', 'delta']);

    const firstPage = service.list({
      include_deleted: false,
      limit: 2,
      offset: 0,
      sort: 'most_eaten',
    });
    expect(firstPage.items.map(food => food.name)).toEqual([
      'Charlie',
      'alpha',
    ]);
    expect(firstPage.total).toBe(4);
    const secondPage = service.list({
      include_deleted: false,
      limit: 2,
      offset: 2,
      sort: 'most_eaten',
    });
    expect(secondPage.items.map(food => food.name)).toEqual(['Bravo', 'delta']);
    expect(secondPage.total).toBe(4);
  });

  it('breaks ties by name and then by ID', () => {
    const {service} = setup();
    const tieOne = service.save({name: 'Tie'});
    const tieTwo = service.save({name: 'Tie'});
    const another = service.save({name: 'Another'});
    const page = service.list({
      include_deleted: false,
      limit: 10,
      offset: 0,
      sort: 'most_eaten',
    });
    const tiedIds = [tieOne.id, tieTwo.id].sort();
    expect(page.items.map(food => food.id)).toEqual([another.id, ...tiedIds]);
  });

  it('queries counts only for the page when the sort does not use them', () => {
    const {db, service} = setup();
    service.save({name: 'Alpha'});
    service.save({name: 'Beta'});
    service.save({name: 'Gamma'});
    const original = db.prepare.bind(db);
    const logQueries: string[] = [];
    Object.defineProperty(db, 'prepare', {
      value: (sql: string) => {
        if (sql.includes('FROM log_entries')) logQueries.push(sql);
        return original(sql);
      },
    });
    service.list({
      include_deleted: false,
      limit: 1,
      offset: 0,
      sort: 'newest',
    });
    const pageQuery = logQueries[0];
    expect(pageQuery).toBeDefined();
    expect((pageQuery?.match(/\?/g) ?? []).length).toBe(1);

    service.list({
      include_deleted: false,
      limit: 1,
      offset: 0,
      sort: 'most_eaten',
    });
    const allQuery = logQueries[1];
    expect(allQuery).toBeDefined();
    expect((allQuery?.match(/\?/g) ?? []).length).toBe(3);
  });
});

describe('SqliteFoodService last_eaten edge cases', () => {
  it('uses the stored food day first when a timed and an untimed entry differ', () => {
    const {db, service} = setup();
    const timedOldDay = service.save({name: 'Timed old day'});
    const untimedNewDay = service.save({name: 'Untimed new day'});
    const timedEarlier = service.save({name: 'Timed earlier'});
    addFoodLog(db, timedOldDay.id, {
      foodDay: '2026-12-26',
      eatenAt: '2026-12-27T01:30:00+05:30',
      logGroup: 'group:edge1',
    });
    addFoodLog(db, untimedNewDay.id, {
      foodDay: '2026-12-27',
      logGroup: 'group:edge2',
    });
    addFoodLog(db, timedEarlier.id, {
      foodDay: '2026-12-26',
      eatenAt: '2026-12-26T23:00:00+05:30',
      logGroup: 'group:edge3',
    });
    const page = service.list({
      include_deleted: false,
      limit: 10,
      offset: 0,
      sort: 'last_eaten',
    });
    expect(page.items.map(food => food.id)).toEqual([
      untimedNewDay.id,
      timedOldDay.id,
      timedEarlier.id,
    ]);
  });
});
