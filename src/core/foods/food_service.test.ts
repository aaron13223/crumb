import {describe, expect, it} from 'vitest';
import {
  FIXED_NOW,
  FixedClock,
  memoryMain,
} from '../../../tests/fixtures/core.ts';
import {CrumbError} from '../contracts/errors.ts';
import {SqliteFoodService} from './food_service.ts';

const ISO_NOW = new Date(FIXED_NOW).toISOString();

function setup(): {
  clock: FixedClock;
  service: SqliteFoodService;
} {
  const db = memoryMain();
  const clock = new FixedClock();
  return {clock, service: new SqliteFoodService(db, clock)};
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
