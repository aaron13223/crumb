import {describe, expect, it} from 'vitest';
import {foodItem, nutrients} from '../../tests/fixtures/core.ts';
import {
  importEntrySchema,
  importLogInputSchema,
  importLogOutputSchema,
} from './import_log.ts';

const CANDIDATE = {
  food: foodItem(),
  match: 'exact' as const,
  portion: {grams: 100, servings: null, known: true, assumed: null},
  nutrients: nutrients(),
  warnings: [],
};

const RESULT = {
  index: 0,
  client_id: 'client-1',
  status: 'added' as const,
  row_ids: [],
  error: null,
  not_sure_because: [],
  candidates: [CANDIDATE],
  notes: [],
};

const OUTPUT = {
  written: false,
  dry_run: true,
  added: 1,
  already_there: 0,
  problems: 0,
  results: [RESULT],
  food_days: ['2026-12-27'],
};

describe('import log schemas', () => {
  it('reports the food and time rules for each entry and not at the body', () => {
    expect(importEntrySchema.safeParse({client_id: 'client-1'}).success).toBe(
      true,
    );
    expect(
      importLogInputSchema.parse({entries: [{client_id: 'client-1'}]}),
    ).toEqual({
      entries: [{client_id: 'client-1'}],
      dry_run: false,
      learn: false,
    });
  });

  it('checks client IDs, water units and the entry count', () => {
    expect(importEntrySchema.safeParse({client_id: ''}).success).toBe(false);
    expect(
      importEntrySchema.safeParse({client_id: 'x'.repeat(201)}).success,
    ).toBe(false);
    expect(
      importEntrySchema.safeParse({
        client_id: 'client-1',
        water: {amount: 1, unit: 'glass'},
      }).success,
    ).toBe(true);
    expect(
      importEntrySchema.safeParse({
        client_id: 'client-1',
        water: {amount: 1, unit: 'cup'},
      }).success,
    ).toBe(false);
    expect(importLogInputSchema.safeParse({entries: []}).success).toBe(false);
    const fiveHundred = Array.from({length: 500}, (value, index) => {
      void value;
      return {client_id: `client-${index}`};
    });
    expect(importLogInputSchema.safeParse({entries: fiveHundred}).success).toBe(
      true,
    );
    expect(
      importLogInputSchema.safeParse({
        entries: [...fiveHundred, {client_id: 'client-500'}],
      }).success,
    ).toBe(false);
  });

  it('documents the necessary fields and limits', () => {
    expect(importEntrySchema.shape.client_id.description).toContain(
      'same ID only one time',
    );
    expect(importEntrySchema.shape.food_day.description).toContain(
      'food_day or eaten_at is necessary',
    );
    expect(importEntrySchema.shape.eaten_at.description).toContain(
      'food_day or eaten_at is necessary',
    );
    expect(importEntrySchema.shape.meal.description).toContain(
      'meal is necessary for food without a time',
    );
    expect(importLogInputSchema.shape.entries.description).toContain(
      'At most 50 entries can have words',
    );
    expect(importLogInputSchema.shape.entries.description).toContain(
      'all entries or none',
    );
    expect(importLogOutputSchema.shape.food_days.description).toContain(
      'changed or would change',
    );
  });

  it('checks the import output and limits candidates to three', () => {
    expect(importLogOutputSchema.safeParse(OUTPUT).success).toBe(true);
    expect(
      importLogOutputSchema.safeParse({
        ...OUTPUT,
        results: [{...RESULT, status: 'missing'}],
      }).success,
    ).toBe(false);
    expect(
      importLogOutputSchema.safeParse({
        ...OUTPUT,
        results: [
          {
            ...RESULT,
            candidates: [CANDIDATE, CANDIDATE, CANDIDATE, CANDIDATE],
          },
        ],
      }).success,
    ).toBe(false);
  });
});
