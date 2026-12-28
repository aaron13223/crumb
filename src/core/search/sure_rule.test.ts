import type {CatalogRankInfo} from './catalog_rank.ts';
import {describe, expect, it} from 'vitest';
import type {FoodItem, FoodCandidate, Portion} from '../../schemas/foods.ts';
import type {Synonyms} from '../contracts/food_lookup.ts';
import {nutrientsForPortion} from '../nutrition/nutrients.ts';
import {foodItem, nutrients} from '../../../tests/fixtures/core.ts';
import {sureRule} from './sure_rule.ts';

function fakeSynonyms(
  wordSynonyms: Record<string, string[]> = {},
  brands: string[] = [],
): Synonyms {
  return {
    groups(text) {
      return text
        .split(' ')
        .filter(word => word !== '')
        .map(word => [word, ...(wordSynonyms[word] ?? [])]);
    },
    brand(text) {
      const padded = ` ${text} `;
      return brands.find(brand => padded.includes(` ${brand} `)) ?? null;
    },
  };
}

function candidate(
  changes: Partial<FoodItem> = {},
  match: FoodCandidate['match'] = 'exact',
): FoodCandidate {
  const food = foodItem(changes);
  const portion: Portion = {
    grams: 100,
    servings: null,
    known: true,
    assumed: null,
  };
  return {
    food,
    match,
    portion,
    nutrients: nutrientsForPortion(food, portion),
    warnings: [],
  };
}

function judge(
  query: string,
  top: FoodCandidate,
  peers: readonly FoodCandidate[] = [],
  synonyms: Synonyms = fakeSynonyms(),
  learned: Parameters<typeof sureRule>[0]['learned'] = null,
): string[] {
  return sureRule({
    query,
    synonyms,
    candidate: top,
    peers: [top, ...peers],
    learned,
  });
}

describe('sureRule', () => {
  it('accepts a clean exact match', () => {
    const top = candidate({kind: 'catalog', food_key: 'demo:1', name: 'Dal'});
    expect(judge('dal', top)).toEqual([]);
  });

  it('requires each request word to match', () => {
    const top = candidate({kind: 'catalog', food_key: 'demo:1', name: 'Dal'});
    const reasons = judge('dal tadka', top, [], fakeSynonyms({dal: ['daal']}));
    expect(reasons.some(reason => /does not match.*tadka/i.test(reason))).toBe(
      true,
    );
    expect(reasons.some(reason => /extra words/i.test(reason))).toBe(false);
  });

  it('checks a named brand and a brand the request did not name', () => {
    const branded = candidate({
      kind: 'catalog',
      food_key: 'demo:1',
      name: 'Granola',
      brand: 'Nibblewell',
    });
    const unrequested = judge('granola', branded);
    expect(unrequested.some(reason => /brand.*Nibblewell/i.test(reason))).toBe(
      true,
    );

    const wrongBrand = judge(
      'morningly granola',
      branded,
      [],
      fakeSynonyms({}, ['morningly']),
    );
    expect(wrongBrand.some(reason => /asked for the brand/i.test(reason))).toBe(
      true,
    );

    const noBrand = judge(
      'nibblewell granola',
      candidate({
        kind: 'catalog',
        food_key: 'demo:1',
        name: 'Granola',
        brand: null,
      }),
      [],
      fakeSynonyms({}, ['nibblewell']),
    );
    expect(noBrand.some(reason => /asked for the brand/i.test(reason))).toBe(
      true,
    );
  });

  it.each(['own', 'recipe', 'meal'] as const)(
    'does not complain about an unrequested brand on a %s food',
    kind => {
      const food = candidate({kind, name: 'Granola', brand: 'Homemade'});
      expect(judge('granola', food)).toEqual([]);
    },
  );

  it('still complains about an unrequested brand on a menu item', () => {
    const food = candidate({
      kind: 'menu',
      food_key: 'menu/cafe/granola/small',
      name: 'Granola',
      brand: 'Cafe',
    });
    expect(judge('granola', food).some(reason => /brand/i.test(reason))).toBe(
      true,
    );
  });

  it('needs no extra words, with plain and regular allowed', () => {
    const extra = candidate({
      kind: 'catalog',
      food_key: 'demo:2',
      name: 'Dal Tadka',
    });
    const reasons = judge('dal', extra);
    expect(reasons.some(reason => /extra words.*tadka/i.test(reason))).toBe(
      true,
    );
    expect(judge('dal', candidate({name: 'Regular Dal'}))).toEqual([]);
    expect(judge('dal', candidate({name: 'Plain Dal'}))).toEqual([]);
  });

  it.each([
    ['Chickpeas, dry', 'chickpeas', 'dry'],
    ['Chickpeas, cooked, boiled', 'chickpeas', 'cooked'],
    ['Dal with Tadka', 'dal', 'with'],
    ['Sugar Free Dal', 'sugar', 'free'],
    ['Diet Cola', 'cola', 'diet'],
    ['Fried Dal', 'dal', 'fried'],
    ['Raw Dal', 'dal', 'raw'],
    ['Dal Box', 'dal', 'box'],
  ])(
    'never treats changing word in %s as an allowed extra',
    (name, query, extra) => {
      const reasons = judge(
        query,
        candidate({kind: 'catalog', food_key: 'demo:9', name}),
      );
      expect(reasons.some(reason => reason.includes(extra))).toBe(true);
    },
  );

  it('uses synonyms and multiword synonym phrases for extra words', () => {
    const curd = candidate({
      kind: 'catalog',
      food_key: 'demo:9',
      name: 'Curd',
    });
    expect(judge('dahi', curd, [], fakeSynonyms({dahi: ['curd']}))).toEqual([]);

    const greenGram = candidate({
      kind: 'catalog',
      food_key: 'demo:10',
      name: 'Green Gram',
    });
    expect(
      judge('moong', greenGram, [], fakeSynonyms({moong: ['green gram']})),
    ).toEqual([]);
  });

  it('fits when any name of the food needs no extra words', () => {
    const food = candidate({
      kind: 'catalog',
      food_key: 'demo:2',
      name: 'Dal Tadka',
      aliases: ['Dal'],
    });
    expect(judge('dal', food)).toEqual([]);
  });

  it('does not let a shorter main name hide a matching alias with extras', () => {
    const food = candidate({
      kind: 'catalog',
      food_key: 'demo:26',
      name: 'Cola',
      aliases: ['Rum with Diet Cola'],
    });
    const reasons = judge('diet cola', food);
    expect(reasons.some(reason => /extra words/i.test(reason))).toBe(true);
  });

  it('reports a close match with a different kcal', () => {
    const first = candidate({
      kind: 'catalog',
      food_key: 'demo:38',
      name: 'Granola',
      nutrients: nutrients({kcal: 380}),
    });
    const second = candidate({
      kind: 'catalog',
      food_key: 'demo:39',
      name: 'Granola',
      nutrients: nutrients({kcal: 520}),
    });
    const reasons = judge('granola', first, [second]);
    expect(reasons.some(reason => /clear winner/i.test(reason))).toBe(true);

    const close = candidate({
      kind: 'catalog',
      food_key: 'demo:40',
      name: 'Granola',
      nutrients: nutrients({kcal: 400}),
    });
    expect(judge('granola', first, [close])).toEqual([]);
  });

  it('ignores a close match that has extra words', () => {
    const first = candidate({
      kind: 'catalog',
      food_key: 'demo:1',
      name: 'Dal',
      nutrients: nutrients({kcal: 100}),
    });
    const second = candidate({
      kind: 'catalog',
      food_key: 'demo:2',
      name: 'Dal Tadka',
      nutrients: nutrients({kcal: 300}),
    });
    expect(judge('dal', first, [second])).toEqual([]);
  });

  it('compares per 100 g when a portion is not known', () => {
    const first = candidate({
      kind: 'catalog',
      food_key: 'demo:38',
      name: 'Granola',
      nutrients: nutrients({kcal: 380}),
    });
    first.portion.known = false;
    first.portion.grams = null;
    const second = candidate({
      kind: 'catalog',
      food_key: 'demo:39',
      name: 'Granola',
      nutrients: nutrients({kcal: 520}),
    });
    second.portion.known = false;
    second.portion.grams = null;
    expect(
      judge('granola', first, [second]).some(reason =>
        /clear winner/i.test(reason),
      ),
    ).toBe(true);
  });

  it('lets a corrected learned name decide', () => {
    const food = candidate({
      kind: 'catalog',
      food_key: 'demo:16',
      name: 'Banana',
      nutrients: nutrients({kcal: 89}),
    });
    const peer = candidate({
      kind: 'catalog',
      food_key: 'demo:17',
      name: 'Banana Milkshake',
      nutrients: nutrients({kcal: 300}),
    });
    const reasons = judge(
      'my usual',
      {...food, match: 'learned'},
      [peer],
      fakeSynonyms(),
      {
        words: 'my usual',
        food_key: 'demo:16',
        amount: 1,
        unit: 'medium',
        corrected: true,
        uses: 2,
      },
    );
    expect(reasons).toEqual([]);
  });

  it.each([
    ['flag', {flags: ['kcal_macros_disagree']}, {}],
    ['estimate', {estimate: true}, {}],
    ['unknown kcal', {nutrients: nutrients({kcal: null})}, {}],
    ['unknown portion', {}, {known: false}],
  ])(
    'a corrected learned name still needs known data (%s)',
    (_label, foodChanges, portionChanges) => {
      const food = candidate({
        kind: 'catalog',
        food_key: 'demo:16',
        name: 'Banana',
        ...foodChanges,
      });
      const top: FoodCandidate = {
        ...food,
        match: 'learned',
        portion: {...food.portion, ...portionChanges},
      };
      const reasons = judge('my usual', top, [], fakeSynonyms(), {
        words: 'my usual',
        food_key: 'demo:16',
        amount: null,
        unit: null,
        corrected: true,
        uses: 1,
      });
      expect(reasons.length).toBeGreaterThan(0);
    },
  );

  it('an uncorrected learned name has to pass the normal checks', () => {
    const food = candidate({kind: 'catalog', food_key: 'demo:1', name: 'Dal'});
    const reasons = judge(
      'dal',
      {...food, match: 'learned'},
      [],
      fakeSynonyms(),
      {
        words: 'dal',
        food_key: 'demo:1',
        amount: null,
        unit: null,
        corrected: false,
        uses: 5,
      },
    );
    expect(reasons).toEqual([]);
    const other = judge(
      'dal',
      {
        ...candidate({kind: 'catalog', food_key: 'demo:2', name: 'Kheer'}),
        match: 'learned',
      },
      [],
      fakeSynonyms(),
      {
        words: 'dal',
        food_key: 'demo:2',
        amount: null,
        unit: null,
        corrected: false,
        uses: 5,
      },
    );
    expect(other).not.toEqual([]);
  });

  it('never accepts a flag, estimate, unknown kcal, unknown portion or typo', () => {
    expect(
      judge(
        'dal',
        candidate({
          kind: 'catalog',
          food_key: 'demo:1',
          name: 'Dal',
          flags: ['kcal_macros_disagree'],
        }),
      ).some(reason => reason.includes('kcal_macros_disagree')),
    ).toBe(true);

    expect(
      judge(
        'dal',
        candidate({
          kind: 'catalog',
          food_key: 'demo:1',
          name: 'Dal',
          estimate: true,
        }),
      ).some(reason => /estimate/i.test(reason)),
    ).toBe(true);

    expect(
      judge(
        'dal',
        candidate({
          kind: 'catalog',
          food_key: 'demo:1',
          name: 'Dal',
          nutrients: nutrients({kcal: null}),
        }),
      ).some(reason => /kcal.*not known/i.test(reason)),
    ).toBe(true);

    const noPortion = candidate({
      kind: 'catalog',
      food_key: 'demo:1',
      name: 'Dal',
    });
    noPortion.portion = {
      grams: null,
      servings: null,
      known: false,
      assumed: null,
    };
    noPortion.nutrients = nutrientsForPortion(
      noPortion.food,
      noPortion.portion,
    );
    expect(
      judge('dal', noPortion).some(reason => /portion/i.test(reason)),
    ).toBe(true);

    expect(
      judge(
        'dal',
        candidate({kind: 'catalog', food_key: 'demo:1', name: 'Dal'}, 'typo'),
      ).some(reason => /typo/i.test(reason)),
    ).toBe(true);
  });

  it('handles the plan examples as not sure', () => {
    const rum = candidate({
      kind: 'catalog',
      food_key: 'demo:26',
      name: 'Rum with Diet Cola',
      nutrients: nutrients({kcal: 90}),
    });
    const dietCola = candidate({
      kind: 'catalog',
      food_key: 'demo:25',
      name: 'Diet Cola',
      brand: 'Fizzco',
      nutrients: nutrients({kcal: null}),
    });
    const dietReasons = judge('diet cola', dietCola, [rum], fakeSynonyms());
    expect(dietReasons.some(reason => /brand/i.test(reason))).toBe(true);
    expect(dietReasons.some(reason => /kcal/i.test(reason))).toBe(true);
    expect(
      judge('diet cola', rum, [], fakeSynonyms()).some(reason =>
        /extra words/i.test(reason),
      ),
    ).toBe(true);

    const cluckers = candidate({
      kind: 'catalog',
      food_key: 'demo:27',
      name: 'Zapper Burger, Cluckers',
      brand: 'Cluckers',
      nutrients: nutrients({kcal: 240}),
    });
    expect(
      judge(
        'cluckers zapper',
        cluckers,
        [],
        fakeSynonyms({}, ['cluckers']),
      ).some(reason => /extra words.*burger/i.test(reason)),
    ).toBe(true);
  });

  it('is not sure when a common alias has a different main-name rival', () => {
    const alias = candidate({
      kind: 'catalog',
      food_key: 'demo:1',
      name: 'Maple Bite',
      aliases: ['Maple Bar'],
      nutrients: nutrients({kcal: 100}),
    });
    const main = candidate({
      kind: 'catalog',
      food_key: 'demo:2',
      name: 'Maple Bar',
      nutrients: nutrients({kcal: 300}),
    });
    const aliasRank: CatalogRankInfo = {rank: 4, sourcePosition: 0};
    const mainRank: CatalogRankInfo = {rank: null, sourcePosition: 1};
    const reasons = sureRule({
      query: 'maple bar',
      synonyms: fakeSynonyms(),
      candidate: alias,
      peers: [alias, main],
      learned: null,
      candidateRank: aliasRank,
      peerRanks: [aliasRank, mainRank],
    });

    expect(reasons.some(reason => /clear winner/i.test(reason))).toBe(true);
  });

  it('uses the source priority and not the rank for two sources', () => {
    const first = candidate({
      kind: 'catalog',
      food_key: 'demo:1',
      name: 'Millet',
      nutrients: nutrients({kcal: 100}),
    });
    const second = candidate({
      kind: 'catalog',
      food_key: 'demo:2',
      name: 'Millet',
      nutrients: nutrients({kcal: 400}),
    });
    const isSure = (
      candidateRank: CatalogRankInfo,
      peerRank: CatalogRankInfo,
    ): boolean =>
      sureRule({
        query: 'millet',
        synonyms: fakeSynonyms(),
        candidate: first,
        peers: [first, second],
        learned: null,
        candidateRank,
        peerRanks: [candidateRank, peerRank],
      }).length === 0;
    const ranked = {rank: 5, sourcePosition: 1};
    // One source: only a peer with no rank is less common.
    expect(isSure(ranked, {rank: null, sourcePosition: 1})).toBe(true);
    expect(isSure(ranked, {rank: 9, sourcePosition: 1})).toBe(false);
    // A later source has a lower priority. Its rank is not important.
    expect(isSure(ranked, {rank: null, sourcePosition: 2})).toBe(true);
    expect(isSure(ranked, {rank: 1, sourcePosition: 2})).toBe(true);
    expect(isSure(ranked, {rank: null, sourcePosition: 0})).toBe(false);
    // Without a rank, nothing shows that the first food is the usual one.
    const unranked = {rank: null, sourcePosition: 1};
    expect(isSure(unranked, {rank: null, sourcePosition: 2})).toBe(false);
  });

  it('reports when an own food replaces the catalog food', () => {
    const top = candidate({
      kind: 'catalog',
      food_key: 'demo:1',
      name: 'Dal',
    });
    const reasons = sureRule({
      query: 'dal',
      synonyms: fakeSynonyms(),
      candidate: top,
      peers: [top],
      learned: null,
      replacedByOwn: true,
    });
    expect(reasons.some(reason => /own food replaces/i.test(reason))).toBe(
      true,
    );
  });
  it('never makes a prefix match sure', () => {
    const top = candidate({
      kind: 'catalog',
      food_key: 'demo:1',
      name: 'Glimmerberry',
    });
    const reasons = sureRule({
      query: 'glimmer',
      synonyms: fakeSynonyms(),
      candidate: top,
      peers: [top],
      learned: null,
      prefixMatch: true,
    });
    expect(reasons.some(reason => /beginning of a word/i.test(reason))).toBe(
      true,
    );
  });

  it('rejects a short request that matches only a rare name word', () => {
    const top = candidate({kind: 'catalog', food_key: 'demo:1', name: 'Zog'});
    const rare = sureRule({
      query: 'zog',
      synonyms: fakeSynonyms(),
      candidate: top,
      peers: [top],
      learned: null,
      isRareNameWord: () => true,
    });
    expect(rare.some(reason => /rare food name word/i.test(reason))).toBe(true);

    const common = sureRule({
      query: 'zog',
      synonyms: fakeSynonyms(),
      candidate: top,
      peers: [top],
      learned: null,
      isRareNameWord: () => false,
    });
    expect(common.some(reason => /rare food name word/i.test(reason))).toBe(
      false,
    );
  });
});
