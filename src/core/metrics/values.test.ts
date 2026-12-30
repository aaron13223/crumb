import {describe, expect, it} from 'vitest';
import {nutrients} from '../../../tests/fixtures/core.ts';
import type {LogEntry} from '../../schemas/log.ts';
import {entryValue, round3} from './values.ts';

describe('entryValue', () => {
  it('reads a column or a micro, and keeps an absent value unknown', () => {
    const entry = {
      nutrients: nutrients({kcal: 0, micros: {iron_mg: 2}}),
    } as LogEntry;
    expect(entryValue(entry, 'kcal')).toBe(0);
    expect(entryValue(entry, 'iron_mg')).toBe(2);
    expect(entryValue(entry, 'potassium_mg')).toBeNull();
    expect(round3(2.00049)).toBe(2);
  });
});
