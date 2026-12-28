import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {YamlSynonyms} from './synonyms.ts';

const synonyms = YamlSynonyms.load();

describe('YamlSynonyms', () => {
  it('starts each group with the word as said', () => {
    expect(synonyms.groups('dahi')).toEqual([
      ['dahi', 'curd', 'yogurt', 'yoghurt', 'doi'],
    ]);
    expect(synonyms.groups('chawal')).toEqual([
      ['chawal', 'rice', 'chaval', 'bhaat', 'bhat', 'steamed rice'],
    ]);
  });

  it('finds the longest phrase first', () => {
    expect(synonyms.groups('green gram')).toEqual([
      ['green gram', 'moong dal', 'moong', 'mung', 'mung dal'],
    ]);
    expect(synonyms.groups('steamed rice')).toHaveLength(1);
    expect(synonyms.groups('steamed rice')[0]?.[0]).toBe('steamed rice');
  });

  it('matches singular and plural forms', () => {
    const plural = synonyms.groups('dosas');
    const singular = synonyms.groups('dosa');
    expect(plural).toHaveLength(1);
    expect(plural[0]?.[0]).toBe('dosas');
    expect(plural[0]).toContain('dosa');
    expect(singular).toHaveLength(1);
    expect(singular[0]).toContain('dose');
    expect(synonyms.groups('green grams')[0]).toContain('moong dal');
  });

  it('keeps a word with no synonyms as a group of one', () => {
    expect(synonyms.groups('quinoa')).toEqual([['quinoa']]);
  });

  it('leaves out words with no meaning for the food', () => {
    const groups = synonyms.groups('some rice of the day');
    expect(groups).toHaveLength(2);
    expect(groups[0]).toContain('rice');
    expect(groups.flat()).not.toContain('some');
    expect(groups.flat()).not.toContain('of');
    expect(groups.flat()).not.toContain('the');
  });

  it('never leaves out every word', () => {
    expect(synonyms.groups('the of a some')).toEqual([
      ['the'],
      ['of'],
      ['a'],
      ['some'],
    ]);
  });

  it('removes aliases that are not the same food', () => {
    expect(synonyms.groups('peanut')).toEqual([['peanut']]);
    expect(synonyms.groups('peanut butter').flat()).not.toContain('peanut');
    expect(synonyms.groups('isolate')).toEqual([['isolate']]);
    expect(synonyms.groups('supplement')).toEqual([['supplement']]);
    expect(synonyms.groups('whey').flat()).not.toContain('isolate');
    expect(synonyms.groups('whey').flat()).not.toContain('supplement');
    expect(synonyms.groups('porridge')).toEqual([['porridge']]);
    expect(synonyms.groups('daliya')).toEqual([['daliya']]);
    expect(synonyms.groups('aloo tikki burger').flat()).not.toContain(
      'aloo tikki burger',
    );
    expect(synonyms.groups('chicken curry').flat()).not.toContain(
      'chicken curry',
    );
    expect(synonyms.groups('chai with milk').flat()).not.toContain(
      'chai with milk',
    );
    expect(synonyms.groups('curd drink').flat()).not.toContain('lassi');
    expect(synonyms.groups('paneer bhurji').flat()).toContain('paneer bhurji');
  });

  it('keeps moong as a synonym of moong dal', () => {
    expect(synonyms.groups('moong')[0]).toContain('moong dal');
  });

  it('finds a one-word or multi-word brand in the text', () => {
    expect(synonyms.brand('KFC Zinger')).toBe('kfc');
    expect(synonyms.brand('The Whole Truth bar')).toBe('the whole truth');
    expect(synonyms.brand("Lay's chips")).toBe('lays');
    expect(synonyms.brand('no known maker here')).toBeNull();
  });

  it('checks the file with Zod', () => {
    const invalid = path.resolve(import.meta.dirname, '../../../package.json');
    expect(() => YamlSynonyms.load(invalid)).toThrow();
  });
});
