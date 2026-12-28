import {describe, expect, it} from 'vitest';
import {catalogKeySchema, foodKeySchema, isCatalogKey} from './common.ts';

describe('reserved key prefixes', () => {
  it('refuses image keys as catalog keys and food keys', () => {
    expect(isCatalogKey('image:abc')).toBe(false);
    expect(catalogKeySchema.safeParse('image:abc').success).toBe(false);
    expect(foodKeySchema.safeParse('image:abc').success).toBe(false);
  });

  it('keeps catalog, own food, recipe and meal keys valid', () => {
    expect(isCatalogKey('usda:173944')).toBe(true);
    expect(catalogKeySchema.safeParse('demo:1').success).toBe(true);
    expect(foodKeySchema.safeParse('own:abc').success).toBe(true);
    expect(foodKeySchema.safeParse('recipe:abc').success).toBe(true);
    expect(foodKeySchema.safeParse('meal:abc').success).toBe(true);
  });
});
