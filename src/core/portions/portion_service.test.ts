import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {foodItem} from '../../../tests/fixtures/core.ts';
import type {FoodItem, Portion} from '../../schemas/foods.ts';
import type {PortionRequest} from '../contracts/food_lookup.ts';
import {loadPortionRules, RulePortionService} from './portion_service.ts';
import type {PortionRules} from './portion_service.ts';

const rules = loadPortionRules();
const portions = new RulePortionService(rules);

function makeFood(name: string, changes: Partial<FoodItem> = {}): FoodItem {
  return foodItem({name, ...changes});
}

const mystery = makeFood('Mystery Food');
const roti = makeFood('Roti');
const rice = makeFood('Rice');
const milk = makeFood('Milk');
const masalaDosa = makeFood('Masala Dosa');
const dosa = makeFood('Dosa');
const eggWhite = makeFood('Egg White');
const curdRice = makeFood('Curd Rice');
const rotiWithWeight = makeFood('Roti', {
  serving_weights: [{unit: 'piece', grams: 50}],
});
const bite = makeFood('Bite', {
  serving_weights: [{unit: 'piece', grams: 40}],
});
const spread = makeFood('Spread', {
  serving_weights: [{unit: 'tablespoon', grams: 20}],
});
const fruit = makeFood('Fruit', {
  serving_weights: [
    {unit: 'small', grams: 50},
    {unit: 'medium', grams: 80},
  ],
});
const ownServing = makeFood('Own Serving', {
  basis: 'per_serving',
  serving_grams: 250,
});
const ownPiece = makeFood('Own Piece', {
  basis: 'per_serving',
  serving_grams: 200,
  serving_weights: [{unit: 'piece', grams: 50}],
});
const recipe = makeFood('My Recipe', {
  kind: 'recipe',
  basis: 'per_serving',
  serving_grams: 200,
});
const meal = makeFood('My Meal', {
  kind: 'meal',
  basis: 'per_serving',
  serving_grams: 200,
});
const pizzaWithSlice = makeFood('Margherita Pizza', {
  serving_weights: [{unit: 'slice', grams: 100}],
});
const pizza = makeFood('Pizza');
const pizzaRoll = makeFood('Pizza Roll');
const juice = makeFood('Juice');
const coke = makeFood('Coke');
const dietCola = makeFood('Diet Cola');
const milkshake = makeFood('Banana Milkshake');

interface PortionCase {
  readonly name: string;
  readonly request: PortionRequest;
  readonly expected: Portion;
}

function portion(
  grams: number | null,
  servings: number | null,
  known: boolean,
  assumed: string | null,
): Portion {
  return {grams, servings, known, assumed};
}

const CASES: readonly PortionCase[] = [
  {
    name: 'stated grams win over amount and unit',
    request: {food: roti, amount: 2, unit: 'roti', grams: 123},
    expected: portion(123, null, true, null),
  },
  {
    name: 'g is grams',
    request: {food: rice, amount: 150, unit: 'g'},
    expected: portion(150, null, true, null),
  },
  {
    name: 'kg is 1000 grams',
    request: {food: rice, amount: 1.5, unit: 'kg'},
    expected: portion(1500, null, true, null),
  },
  {
    name: 'gm is a spelling variant of g',
    request: {food: rice, amount: 3, unit: 'gm'},
    expected: portion(3, null, true, null),
  },
  {
    name: 'gms is a spelling variant of g',
    request: {food: rice, amount: 2, unit: 'gms'},
    expected: portion(2, null, true, null),
  },
  {
    name: 'ml counts as grams for a per-100-g food',
    request: {food: milk, amount: 250, unit: 'ml'},
    expected: portion(250, null, true, '1 ml = 1 g'),
  },
  {
    name: 'l counts as 1000 ml of a per-100-g food',
    request: {food: milk, amount: 0.5, unit: 'l'},
    expected: portion(500, null, true, '1 l = 1000 g'),
  },
  {
    name: 'ml is not grams for a per-serving food',
    request: {food: ownServing, amount: 250, unit: 'ml'},
    expected: portion(null, null, false, null),
  },
  {
    name: 'the food serving weight wins with a plural unit',
    request: {food: bite, amount: 2, unit: 'pieces'},
    expected: portion(80, null, true, null),
  },
  {
    name: 'serving weights compare tbsp with tablespoon',
    request: {food: spread, amount: 1, unit: 'tbsp'},
    expected: portion(20, null, true, null),
  },
  {
    name: 'serving weights compare pcs with piece',
    request: {food: bite, amount: 2, unit: 'pcs'},
    expected: portion(80, null, true, null),
  },
  {
    name: 'the food serving weight comes before an item rule',
    request: {food: rotiWithWeight, amount: 1, unit: 'piece'},
    expected: portion(50, null, true, null),
  },
  {
    name: 'an item rule accepts the roti unit',
    request: {food: roti, amount: 2, unit: 'roti'},
    expected: portion(70, null, true, '1 roti = 35 g'),
  },
  {
    name: 'an item rule accepts piece for roti',
    request: {food: roti, amount: 2, unit: 'piece'},
    expected: portion(70, null, true, '1 piece = 35 g'),
  },
  {
    name: 'masala dosa uses the longest item rule',
    request: {food: masalaDosa, amount: 1, unit: 'piece'},
    expected: portion(120, null, true, '1 piece = 120 g'),
  },
  {
    name: 'plain dosa uses the dosa item rule',
    request: {food: dosa, amount: 1, unit: 'piece'},
    expected: portion(100, null, true, '1 piece = 100 g'),
  },
  {
    name: 'egg white uses the longest item rule',
    request: {food: eggWhite, amount: 1, unit: 'piece'},
    expected: portion(33, null, true, '1 piece = 33 g'),
  },
  {
    name: 'curd rice falls back to the general unit rule',
    request: {food: curdRice, amount: 1, unit: 'bowl'},
    expected: portion(250, null, true, '1 bowl = 250 g'),
  },
  {
    name: 'request words do not turn another food into a dosa',
    request: {food: mystery, words: 'masala dosa', amount: 1, unit: 'piece'},
    expected: portion(null, null, false, null),
  },
  {
    name: 'an item rule missing the unit falls through to units',
    request: {food: roti, amount: 1, unit: 'bowl'},
    expected: portion(250, null, true, '1 bowl = 250 g'),
  },
  {
    name: 'a katori general rule is known',
    request: {food: mystery, amount: 2, unit: 'katori'},
    expected: portion(300, null, true, '1 katori = 150 g'),
  },
  {
    name: 'tablespoon finds the tbsp general rule',
    request: {food: mystery, amount: 2, unit: 'tablespoon'},
    expected: portion(30, null, true, '1 tbsp = 15 g'),
  },
  {
    name: 'a generic piece guess is unknown',
    request: {food: mystery, amount: 1, unit: 'piece'},
    expected: portion(null, null, false, null),
  },
  {
    name: 'a generic serving guess is not known',
    request: {food: mystery, amount: 1, unit: 'serving'},
    expected: portion(100, null, false, '1 serving = 100 g'),
  },
  {
    name: 'a generic plate guess is not known',
    request: {food: mystery, amount: 1, unit: 'plate'},
    expected: portion(300, null, false, '1 plate = 300 g'),
  },
  {
    name: 'a generic pack small guess is not known',
    request: {food: mystery, amount: 1, unit: 'pack small'},
    expected: portion(30, null, false, '1 pack small = 30 g'),
  },
  {
    name: 'an unknown unit is unknown',
    request: {food: mystery, amount: 1, unit: 'bucket'},
    expected: portion(null, null, false, null),
  },
  {
    name: 'no unit and no amount uses the item usual unit',
    request: {food: roti},
    expected: portion(35, null, true, '1 roti = 35 g'),
  },
  {
    name: 'no unit and no amount prefers piece, serving, medium',
    request: {food: fruit},
    expected: portion(80, null, true, '1 medium = 80 g'),
  },
  {
    name: 'no unit, amount or rule is unknown',
    request: {food: mystery},
    expected: portion(null, null, false, null),
  },
  {
    name: 'per-serving unit serving is a number of servings',
    request: {food: ownServing, amount: 2, unit: 'serving'},
    expected: portion(500, 2, true, null),
  },
  {
    name: 'per-serving size words are a number of servings',
    request: {food: ownServing, amount: 2, unit: 'medium'},
    expected: portion(500, 2, true, null),
  },
  {
    name: 'per-serving no unit and an amount is servings',
    request: {food: ownServing, amount: 2},
    expected: portion(500, 2, true, null),
  },
  {
    name: 'per-serving no unit and no amount is one serving',
    request: {food: ownServing},
    expected: portion(250, 1, true, '1 serving = 250 g'),
  },
  {
    name: 'per-serving grams become servings',
    request: {food: ownServing, amount: 500, unit: 'g'},
    expected: portion(500, 2, true, null),
  },
  {
    name: 'per-serving stated grams become servings',
    request: {food: ownServing, grams: 125},
    expected: portion(125, 0.5, true, null),
  },
  {
    name: 'per-serving serving weight also gives servings',
    request: {food: ownPiece, amount: 2, unit: 'piece'},
    expected: portion(100, 0.5, true, null),
  },
  {
    name: 'a recipe accepts servings',
    request: {food: recipe, amount: 2, unit: 'serving'},
    expected: portion(400, 2, true, null),
  },
  {
    name: 'a recipe accepts grams',
    request: {food: recipe, amount: 300, unit: 'g'},
    expected: portion(300, 1.5, true, null),
  },
  {
    name: 'a saved meal rejects an item unit',
    request: {food: meal, amount: 1, unit: 'katori'},
    expected: portion(null, null, false, null),
  },
  {
    name: 'a recipe rejects a size word',
    request: {food: recipe, amount: 1, unit: 'medium'},
    expected: portion(null, null, false, null),
  },
  {
    name: 'a recipe rejects millilitres',
    request: {food: recipe, amount: 100, unit: 'ml'},
    expected: portion(null, null, false, null),
  },
  {
    name: 'medium pizza with no unit is a whole pizza',
    request: {food: pizzaWithSlice, words: 'medium pizza', amount: 1},
    expected: portion(620, null, true, '1 medium pizza = 620 g'),
  },
  {
    name: 'whole pizza needs only medium pizza words',
    request: {food: pizza, words: 'medium pizza'},
    expected: portion(620, null, true, '1 medium pizza = 620 g'),
  },
  {
    name: 'medium pizza with unit piece is a whole pizza',
    request: {food: pizza, words: 'medium pizza', amount: 1, unit: 'piece'},
    expected: portion(620, null, true, '1 medium pizza = 620 g'),
  },
  {
    name: 'a size unit chooses the whole pizza size',
    request: {food: pizza, amount: 1, unit: 'large'},
    expected: portion(1000, null, true, '1 large pizza = 1000 g'),
  },
  {
    name: 'unit size uses the size in the request words',
    request: {food: pizza, words: 'medium pizza', amount: 1, unit: 'size'},
    expected: portion(620, null, true, '1 medium pizza = 620 g'),
  },
  {
    name: 'two pieces of pizza are two slices',
    request: {
      food: pizzaWithSlice,
      words: 'medium pizza',
      amount: 2,
      unit: 'piece',
    },
    expected: portion(200, null, true, '1 slice = 100 g'),
  },
  {
    name: 'a pizza slice uses the food serving weight',
    request: {food: pizzaWithSlice, amount: 2, unit: 'slice'},
    expected: portion(200, null, true, null),
  },
  {
    name: 'a pizza slice without a food weight uses the item rule',
    request: {food: pizza, amount: 2, unit: 'slice'},
    expected: portion(200, null, true, '1 slice = 100 g'),
  },
  {
    name: 'whole_not turns the whole pizza rule off',
    request: {
      food: pizzaRoll,
      words: 'medium pizza',
      amount: 1,
      unit: 'piece',
    },
    expected: portion(null, null, false, null),
  },
  {
    name: 'a drink with no rule gets a 200 ml serve',
    request: {food: juice, amount: 1, unit: 'serving'},
    expected: portion(200, null, false, '1 serve = 200 ml'),
  },
  {
    name: 'a drink with no unit and no amount gets one serve',
    request: {food: juice},
    expected: portion(200, null, false, '1 serve = 200 ml'),
  },
  {
    name: 'a drink glass comes from the units file',
    request: {food: juice, amount: 1, unit: 'glass'},
    expected: portion(250, null, true, '1 glass = 250 g'),
  },
  {
    name: 'a drink can comes from the units file',
    request: {food: coke, amount: 1, unit: 'can'},
    expected: portion(330, null, true, '1 can = 330 g'),
  },
  {
    name: 'cola is a drink and gets a 200 ml serve',
    request: {food: dietCola, amount: 1, unit: 'serving'},
    expected: portion(200, null, false, '1 serve = 200 ml'),
  },
  {
    name: 'a milkshake is a drink and gets a 200 ml serve',
    request: {food: milkshake, amount: 1, unit: 'serving'},
    expected: portion(200, null, false, '1 serve = 200 ml'),
  },
  {
    name: 'a drink item rule still overrides the 200 ml serve',
    request: {food: milk, amount: 1, unit: 'serving'},
    expected: portion(200, null, false, '1 serve = 200 ml'),
  },
];

describe('RulePortionService', () => {
  it('loads checked rules from data/portions.yaml', () => {
    expect(rules.units.katori).toBe(150);
    expect(rules.items.roti?.piece).toBe(35);
    expect(rules.whole.pizza?.medium).toBe(620);
  });

  it('checks the YAML with Zod', () => {
    const invalid = path.resolve(import.meta.dirname, '../../../package.json');
    expect(() => loadPortionRules(invalid)).toThrow();
  });

  it.each(CASES)('$name', ({request, expected}) => {
    expect(portions.resolve(request)).toEqual(expected);
  });

  it('uses the general unit rule for curd rice instead of curd or rice', () => {
    expect(portions.resolve({food: curdRice, amount: 1, unit: 'bowl'})).toEqual(
      portion(250, null, true, '1 bowl = 250 g'),
    );
  });
});

it.each([
  ['Egg Curry', 1, 'piece', null, false],
  ['Orange Juice', undefined, undefined, 200, false],
  ['Paneer Paratha', 3, 'piece', 240, true],
  ['Banana, raw', 1, 'medium', 118, true],
])('reads the kind of food from the end of its name: %s', (...row) => {
  const [name, amount, unit, grams, known] = row;
  const service = new RulePortionService(loadPortionRules());
  const portion = service.resolve({food: foodItem({name}), amount, unit});
  expect([portion.grams, portion.known]).toEqual([grams, known]);
});

it('matches a serving weight that has a note in brackets', () => {
  const food = foodItem({
    name: 'Apple',
    serving_weights: [{unit: 'medium (2-3/4" dia)', grams: 138}],
  });
  const service = new RulePortionService(loadPortionRules());
  expect(service.resolve({food, amount: 1, unit: 'medium'}).grams).toBe(138);
});

describe('a count without a unit', () => {
  const rules = new RulePortionService(loadPortionRules());
  const almonds = makeFood('Almonds', {
    serving_weights: [{unit: 'serve', grams: 30}],
  });

  it('means pieces when the food has a piece weight', () => {
    expect(rules.resolve({food: almonds, amount: 10}).grams).toBeCloseTo(12);
  });

  it('is the usual portion when no amount is given', () => {
    expect(rules.resolve({food: almonds}).grams).toBe(30);
  });
});

describe('a unit that is the last word of the food name', () => {
  const wrap = makeFood('Paneer Wrap', {kind: 'menu', basis: 'per_serving'});

  it('means one serving when the values are for one serving', () => {
    for (const unit of ['wrap', 'wraps', 'Wrap']) {
      const portion = portions.resolve({food: wrap, amount: 2, unit});
      expect(portion).toMatchObject({known: true, servings: 2, grams: null});
    }
  });

  it('is not guessed for another word or for values per 100 g', () => {
    const other = portions.resolve({food: wrap, amount: 1, unit: 'paneer'});
    expect(other.known).toBe(false);
    const per100 = makeFood('Paneer Wrap');
    const portion = portions.resolve({food: per100, amount: 1, unit: 'wrap'});
    expect(portion.servings).toBeNull();
  });

  it('gives way to a weight that the food itself has', () => {
    const weighed = makeFood('Test Slice', {
      basis: 'per_serving',
      serving_grams: 200,
      serving_weights: [{unit: 'slice', grams: 50}],
    });
    const portion = portions.resolve({food: weighed, amount: 1, unit: 'slice'});
    expect(portion.grams).toBe(50);
  });
});

describe('reads an amount from a query', () => {
  const service = new RulePortionService(loadPortionRules());

  it.each([
    ['2 katori zorblax', 2, 'katori', 'zorblax'],
    ['half plate zorblax', 0.5, 'plate', 'zorblax'],
    ['250ml zorblax', 250, 'ml', 'zorblax'],
    ['two slices of zorblax', 2, 'slice', 'zorblax'],
    ['one piece of zorblax', 1, 'piece', 'zorblax'],
    ['3 zorblax', 3, undefined, 'zorblax'],
    ['1 big zorblax', 1, undefined, 'zorblax'],
  ])('reads %s', (text, amount, unit, remaining) => {
    const parsed = service.readQuery(text);
    expect(parsed.amount).toBe(amount);
    expect(parsed.unit).toBe(unit);
    expect(parsed.text).toBe(remaining);
  });

  it('reads a unit after a filler word', () => {
    const parsed = service.readQuery('a handful of zorblax');
    expect(parsed).toEqual({unit: 'handful', text: 'zorblax'});
  });

  it('removes a size word and keeps the food words', () => {
    expect(service.readQuery('medium zorblax')).toEqual({text: 'zorblax'});
  });

  it('does not read a protein value as the amount', () => {
    expect(service.readQuery('zorblax bar 35g protein')).toEqual({
      text: 'zorblax bar',
    });
    expect(service.readQuery('2 zorblax bar (35 g protein)')).toEqual({
      amount: 2,
      text: 'zorblax bar',
    });
    expect(service.readQuery('30 g protein')).toEqual({
      amount: 30,
      unit: 'g',
      text: 'protein',
    });
  });

  it('leaves a plain query unchanged', () => {
    expect(service.readQuery('zorblax')).toEqual({text: 'zorblax'});
  });
});

function rulesWith(changes: Partial<PortionRules> = {}): PortionRules {
  return {
    units: {},
    whole: {},
    whole_not: [],
    drinks: [],
    items: {},
    ...changes,
  };
}

describe('item rules from other names', () => {
  const service = new RulePortionService(
    rulesWith({
      units: {piece: 100, cup: 240},
      items: {
        blip: {piece: 1.5, cup: 50},
        zorblax: {piece: 10},
      },
    }),
  );

  it('uses another name when the main name has no rule', () => {
    const food = makeFood('Kablooey', {aliases: ['Blips']});
    expect(service.resolve({food, amount: 5, unit: 'piece'})).toEqual(
      portion(7.5, null, true, '1 piece = 1.5 g'),
    );
  });

  it('uses the main name before another name', () => {
    const food = makeFood('Zorblax', {aliases: ['Blip']});
    expect(service.resolve({food, amount: 2, unit: 'piece'})).toEqual(
      portion(20, null, true, '1 piece = 10 g'),
    );
  });

  it('does not use part of another name', () => {
    const food = makeFood('Kablooey', {aliases: ['Roasted Blips']});
    expect(service.resolve({food, amount: 1, unit: 'cup'})).toEqual(
      portion(240, null, true, '1 cup = 240 g'),
    );
  });

  it('keeps a food weight before an item rule', () => {
    const food = makeFood('Kablooey', {
      aliases: ['Blips'],
      serving_weights: [{unit: 'piece', grams: 2}],
    });
    expect(service.resolve({food, amount: 5, unit: 'piece'})).toEqual(
      portion(10, null, true, null),
    );
  });

  it('keeps a food weight with no unit and an amount', () => {
    const food = makeFood('Kablooey', {
      aliases: ['Blips'],
      serving_weights: [{unit: 'piece', grams: 2}],
    });
    expect(service.resolve({food, amount: 5})).toEqual(
      portion(10, null, true, '1 piece = 2 g'),
    );
  });
});

describe('general guesses for counted units', () => {
  const service = new RulePortionService(
    rulesWith({
      units: {
        piece: 100,
        small: 90,
        medium: 120,
        large: 180,
        serving: 100,
        plate: 300,
        pack: 50,
        'pack small': 30,
      },
      drinks: ['zorblax'],
    }),
  );
  const food = makeFood('Mystery Food');

  it.each(['piece', 'small', 'medium', 'large'])(
    'returns an unknown portion for a general %s guess',
    unit => {
      expect(service.resolve({food, amount: 2, unit})).toEqual(
        portion(null, null, false, null),
      );
    },
  );

  it.each([
    ['serving', 100, '1 serving = 100 g'],
    ['plate', 300, '1 plate = 300 g'],
    ['pack', 50, '1 pack = 50 g'],
    ['pack small', 30, '1 pack small = 30 g'],
  ])('keeps the general guess for %s', (unit, grams, assumed) => {
    expect(service.resolve({food, amount: 1, unit})).toEqual(
      portion(grams, null, false, assumed),
    );
  });

  it('keeps the drink guess', () => {
    const drink = makeFood('Zorblax');
    expect(service.resolve({food: drink, amount: 1, unit: 'serving'})).toEqual(
      portion(200, null, false, '1 serve = 200 ml'),
    );
  });

  it('keeps a specific item piece weight', () => {
    const specific = new RulePortionService(
      rulesWith({
        units: {piece: 100},
        items: {zorblax: {piece: 7}},
      }),
    );
    expect(
      specific.resolve({food: makeFood('Zorblax'), amount: 2, unit: 'piece'}),
    ).toEqual(portion(14, null, true, '1 piece = 7 g'));
  });
});

interface UsualCase {
  readonly name: string;
  readonly weights: readonly {readonly unit: string; readonly grams: number}[];
  readonly grams: number;
  readonly unit: string;
}

const USUAL_CASES: readonly UsualCase[] = [
  {
    name: 'serving before plate',
    weights: [
      {unit: 'piece', grams: 5},
      {unit: 'plate', grams: 300},
      {unit: 'serving', grams: 150},
    ],
    grams: 150,
    unit: 'serving',
  },
  {
    name: 'plate before bowl',
    weights: [
      {unit: 'piece', grams: 5},
      {unit: 'bowl', grams: 250},
      {unit: 'plate', grams: 300},
    ],
    grams: 300,
    unit: 'plate',
  },
  {
    name: 'bowl before katori',
    weights: [
      {unit: 'piece', grams: 5},
      {unit: 'katori', grams: 150},
      {unit: 'bowl', grams: 250},
    ],
    grams: 250,
    unit: 'bowl',
  },
  {
    name: 'katori before cup',
    weights: [
      {unit: 'piece', grams: 5},
      {unit: 'cup', grams: 240},
      {unit: 'katori', grams: 150},
    ],
    grams: 150,
    unit: 'katori',
  },
  {
    name: 'cup before handful',
    weights: [
      {unit: 'piece', grams: 5},
      {unit: 'handful', grams: 40},
      {unit: 'cup', grams: 240},
    ],
    grams: 240,
    unit: 'cup',
  },
  {
    name: 'handful when no other usual unit exists',
    weights: [
      {unit: 'piece', grams: 5},
      {unit: 'handful', grams: 40},
    ],
    grams: 40,
    unit: 'handful',
  },
  {
    name: 'piece when no larger usual unit exists',
    weights: [
      {unit: 'piece', grams: 5},
      {unit: 'slice', grams: 10},
    ],
    grams: 5,
    unit: 'piece',
  },
  {
    name: 'serving for a 19 g piece',
    weights: [
      {unit: 'piece', grams: 19},
      {unit: 'serving', grams: 150},
    ],
    grams: 150,
    unit: 'serving',
  },
  {
    name: 'piece for a 20 g piece',
    weights: [
      {unit: 'piece', grams: 20},
      {unit: 'serving', grams: 150},
    ],
    grams: 20,
    unit: 'piece',
  },
];

describe('the usual portion with no amount and no unit', () => {
  const service = new RulePortionService(rulesWith({units: {piece: 100}}));

  it.each(USUAL_CASES)('uses the $unit for $name', testCase => {
    const food = makeFood('Crisp', {serving_weights: [...testCase.weights]});
    expect(service.resolve({food})).toEqual(
      portion(
        testCase.grams,
        null,
        true,
        `1 ${testCase.unit} = ${testCase.grams} g`,
      ),
    );
  });

  it('keeps the piece when the amount is present', () => {
    const food = makeFood('Crisp', {
      serving_weights: [
        {unit: 'piece', grams: 5},
        {unit: 'serving', grams: 150},
      ],
    });
    expect(service.resolve({food, amount: 10})).toEqual(
      portion(50, null, true, '1 piece = 5 g'),
    );
  });

  it('uses a serving with a note as the usual unit', () => {
    const food = makeFood('Crisp', {
      serving_weights: [
        {unit: 'piece', grams: 5},
        {unit: 'serve(1/3 can)', grams: 150},
      ],
    });
    expect(service.resolve({food})).toEqual(
      portion(150, null, true, '1 serve = 150 g'),
    );
  });

  it('uses an item rule serving when the piece is first', () => {
    const itemRules = new RulePortionService(
      rulesWith({
        units: {piece: 100},
        items: {zorblax: {piece: 5, serving: 150}},
      }),
    );
    const food = makeFood('Zorblax');
    expect(itemRules.resolve({food})).toEqual(
      portion(150, null, true, '1 serving = 150 g'),
    );
  });

  it('keeps an item rule piece when the amount is present', () => {
    const itemRules = new RulePortionService(
      rulesWith({
        units: {piece: 100},
        items: {zorblax: {piece: 5, serving: 150}},
      }),
    );
    expect(itemRules.resolve({food: makeFood('Zorblax'), amount: 10})).toEqual(
      portion(50, null, true, '1 piece = 5 g'),
    );
  });

  it('keeps an item rule piece when no larger usual unit exists', () => {
    const itemRules = new RulePortionService(
      rulesWith({
        units: {piece: 100},
        items: {zorblax: {piece: 5, slice: 10}},
      }),
    );
    expect(itemRules.resolve({food: makeFood('Zorblax')})).toEqual(
      portion(5, null, true, '1 piece = 5 g'),
    );
  });

  it('uses an item rule with a unit note as the usual unit', () => {
    const itemRules = new RulePortionService(
      rulesWith({
        units: {piece: 100},
        items: {zorblax: {piece: 5, 'serve(1/3 can)': 150}},
      }),
    );
    expect(itemRules.resolve({food: makeFood('Zorblax')})).toEqual(
      portion(150, null, true, '1 serve = 150 g'),
    );
  });

  it('prefers the unit with the same note', () => {
    const food = makeFood('Crisp', {
      serving_weights: [
        {unit: 'cup (whole)', grams: 100},
        {unit: 'cup (chopped)', grams: 150},
      ],
    });
    expect(service.resolve({food, amount: 1, unit: 'cup (chopped)'})).toEqual(
      portion(150, null, true, null),
    );
  });

  it('matches a food weight when the request unit has a note', () => {
    const food = makeFood('Crisp', {
      serving_weights: [{unit: 'serve(1/3 can)', grams: 150}],
    });
    expect(service.resolve({food, amount: 1, unit: 'serve(1/3 can)'})).toEqual(
      portion(150, null, true, null),
    );
  });
});

describe('piece weights for small foods', () => {
  const service = new RulePortionService(
    rulesWith({
      units: {piece: 100},
      items: {zorblax: {piece: 0.8}},
    }),
  );

  it('uses a small item piece weight for an amount', () => {
    expect(
      service.resolve({food: makeFood('Zorblax'), amount: 5, unit: 'piece'}),
    ).toEqual(portion(4, null, true, '1 piece = 0.8 g'));
  });

  it('uses a small item piece weight without a unit', () => {
    expect(service.resolve({food: makeFood('Zorblax'), amount: 5})).toEqual(
      portion(4, null, true, '1 piece = 0.8 g'),
    );
  });
});
