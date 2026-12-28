import {describe, expect, it} from 'vitest';
import {
  FixedClock,
  memoryMain,
  noReplacements,
} from '../../../tests/fixtures/core.ts';
import {fixtureCatalog} from '../../../tests/fixtures/catalog.ts';
import {CatalogProvider} from '../search/catalog_provider.ts';
import {SqliteFoodService} from '../foods/food_service.ts';
import {
  RulePortionService,
  loadPortionRules,
} from '../portions/portion_service.ts';
import {SqliteRecipeService} from '../recipes/recipe_service.ts';
import {ProviderFoodLookup} from './food_lookup.ts';

describe('ProviderFoodLookup', () => {
  it('routes each key to its provider by kind', () => {
    const main = memoryMain();
    const clock = new FixedClock();
    const lookup = new ProviderFoodLookup();
    const catalog = new CatalogProvider(fixtureCatalog());
    const ownFoods = new SqliteFoodService(main, clock);
    lookup.add(catalog);
    lookup.add(ownFoods);
    const own = ownFoods.save({name: 'My Toast', nutrients: {kcal: 200}});

    expect(lookup.get('demo:1')?.name).toBe('Dal');
    expect(lookup.get('usda:101')?.name).toBe('Broccoli, raw');
    expect(lookup.get(own.id)?.name).toBe('My Toast');
    expect(lookup.get('own:missing00')?.name).toBeUndefined();
    expect(lookup.get('usda:missing')).toBeNull();
    expect(lookup.get('not-a-key')).toBeNull();
    expect(lookup.get('unknown:1')).toBeNull();
  });

  it('can be filled after recipes and meals are made with it', () => {
    const main = memoryMain();
    const clock = new FixedClock();
    const lookup = new ProviderFoodLookup();
    const foods = new SqliteFoodService(main, clock);
    lookup.add(foods);
    const portions = new RulePortionService(loadPortionRules());
    const recipes = new SqliteRecipeService({
      replacements: noReplacements,
      db: main,
      clock,
      foods: lookup,
      portions,
    });
    const recipe = recipes.save({
      name: 'Toast',
      ingredients: [
        {name: 'Bread', amount: 1, unit: 'slice', nutrients: {kcal: 100}},
      ],
    }).recipe;

    expect(lookup.get(recipe.id)).toBeNull();
    lookup.add(recipes);
    expect(lookup.get(recipe.id)?.name).toBe('Toast');
    expect(lookup.get(recipe.id)?.kind).toBe('recipe');
  });
  it('finds the present catalog food through an old key', () => {
    const lookup = new ProviderFoodLookup();
    const catalog = new CatalogProvider(
      fixtureCatalog(undefined, new Map([['demo:old', 'demo:1']])),
    );
    lookup.add(catalog);

    expect(lookup.get('demo:old')).toMatchObject({
      food_key: 'demo:1',
      kind: 'catalog',
      name: 'Dal',
    });
  });

  it('keeps the catalog food for an explicit catalog key that an own food replaces', () => {
    const main = memoryMain();
    const clock = new FixedClock();
    const lookup = new ProviderFoodLookup();
    const catalog = new CatalogProvider(fixtureCatalog());
    const ownFoods = new SqliteFoodService(main, clock);
    main
      .prepare(
        `INSERT INTO own_foods
           (id, name, aliases_json, brand, basis, serving_grams, nutrients_json,
            serving_weights_json, estimate, source_url, source_note, created_at,
            updated_at, deleted_at, replaces, flags_json)
         VALUES ('own:replace001', 'My Dal', '[]', NULL, 'per_100g', NULL,
           '{"kcal":200}', '[]', 0, NULL, NULL, '2026-12-20T00:00:00.000Z',
           '2026-12-20T00:00:00.000Z', NULL, 'demo:1', '[]')`,
      )
      .run();
    lookup.add(catalog);
    lookup.add(ownFoods);

    expect(lookup.get('demo:1')).toMatchObject({
      food_key: 'demo:1',
      kind: 'catalog',
      name: 'Dal',
    });
    expect(lookup.get('own:replace001')).toMatchObject({
      food_key: 'own:replace001',
      kind: 'own',
      name: 'My Dal',
    });
  });
});
