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
});
