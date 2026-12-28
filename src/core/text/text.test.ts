import {describe, expect, it} from 'vitest';
import {foodItem} from '../../../tests/fixtures/core.ts';
import {matchItems, similarity} from './match.ts';
import {normalizeText, singular, slugify} from './normalize.ts';

describe('normalizeText', () => {
  it.each([
    ["Lay's Crème & Onion", 'lays creme and onion'],
    ['1.5% Milk, cold.', '1.5% milk cold'],
    ['  Dal-Tadka (home) ', 'dal tadka home'],
    ['...', ''],
  ])('%s', (input, output) => {
    expect(normalizeText(input)).toBe(output);
  });
});

it.each([
  ['eggs', 'egg'],
  ['berries', 'berry'],
  ['tomatoes', 'tomato'],
  ['hummus', 'hummus'],
  ['peas', 'pea'],
  ['rotis', 'roti'],
])('singular of %s', (word, expected) => {
  expect(singular(word)).toBe(expected);
});

it('makes slugs', () => {
  expect(slugify('Blue Tokai — Café')).toBe('blue-tokai-cafe');
});

describe('matchItems', () => {
  const items = [
    foodItem({name: 'Egg Curry'}),
    foodItem({name: 'Omelette', aliases: ['Masala Eggs']}),
    foodItem({name: 'Green Gram Salad'}),
  ];

  it('needs a hit in each word group, in any name', () => {
    const query = {text: 'egg', wordGroups: [['egg']], limit: 5};
    expect(
      matchItems(items, {...query, mode: 'words'}).map(i => i.name),
    ).toEqual(['Egg Curry', 'Omelette']);
  });

  it('matches a synonym phrase', () => {
    const wordGroups = [['moong', 'green gram'], ['salad']];
    const found = matchItems(items, {
      text: 'moong salad',
      wordGroups,
      mode: 'words',
      limit: 5,
    });
    expect(found.map(i => i.name)).toEqual(['Green Gram Salad']);
  });

  it('finds a typo', () => {
    const found = matchItems(items, {
      text: 'omlete',
      wordGroups: [['omlete']],
      mode: 'typo',
      limit: 5,
    });
    expect(found.map(i => i.name)).toEqual(['Omelette']);
    expect(similarity('dal', 'dal')).toBe(1);
  });
});
