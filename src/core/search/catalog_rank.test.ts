import {describe, expect, it} from 'vitest';
import {foodItem} from '../../../tests/fixtures/core.ts';
import {compareRank, rankOf, rememberRank} from './catalog_rank.ts';

describe('catalog rank metadata', () => {
  it('remembers the rank with its source position', () => {
    const food = foodItem({kind: 'catalog', food_key: 'demo:1'});
    rememberRank(food, 4, 1);
    expect(rankOf(food)).toEqual({rank: 4, sourcePosition: 1});
    expect(rankOf(foodItem())).toBeUndefined();
  });

  it('compares ranks only inside one source', () => {
    expect(
      compareRank(
        {rank: 10, sourcePosition: 0},
        {rank: 1, sourcePosition: 0},
        1_000_000_000,
      ),
    ).toBe(9);
    expect(
      compareRank(
        {rank: 10, sourcePosition: 0},
        {rank: 1, sourcePosition: 1},
        1_000_000_000,
      ),
    ).toBeNull();
    expect(
      compareRank(
        {rank: null, sourcePosition: 0},
        {rank: 1, sourcePosition: 0},
        1_000_000_000,
      ),
    ).toBe(999_999_999);
  });
});
