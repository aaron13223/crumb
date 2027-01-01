import {describe, expect, it} from 'vitest';
import {saveFoodInputSchema} from '../../schemas/foods.ts';
import {
  logFoodInputSchema,
  logWaterInputSchema,
  updateEntryInputSchema,
  updateEntryOutputSchema,
} from '../../schemas/log.ts';
import type {LogEntry, WaterEntry} from '../../schemas/log.ts';
import {SqliteImageService} from '../images/image_service.ts';
import {crumbError, errorCode, setupFlow} from './test_helpers.ts';
import type {FlowTestContext} from './test_helpers.ts';

const DAY = '2026-12-27';
const OTHER_DAY = '2026-12-26';

function update(flow: FlowTestContext, data: Record<string, unknown>) {
  return flow.app.updateEntry(updateEntryInputSchema.parse(data));
}

function logOne(
  flow: FlowTestContext,
  item: Record<string, unknown> = {
    food_key: 'demo:2',
    amount: 1,
    unit: 'katori',
  },
): LogEntry {
  const entry = flow.app.logFood(
    logFoodInputSchema.parse({items: [item], food_day: DAY, meal: 'lunch'}),
  ).entries[0];
  if (entry === undefined) throw new Error('No entry was logged.');
  return entry;
}

function logWater(flow: FlowTestContext): WaterEntry {
  return flow.app.logWater(
    logWaterInputSchema.parse({amount: 250, unit: 'ml', food_day: DAY}),
  ).entry;
}

/** All fields that going back restores or keeps. */
function content(entry: LogEntry | WaterEntry | null) {
  if (entry === null) throw new Error('No entry.');
  const {version: _version, updated_at: _updated, ...rest} = entry;
  return rest;
}

function storedVersion(flow: FlowTestContext, id: string): unknown {
  return flow.main
    .prepare('SELECT version FROM log_entries WHERE id = ?')
    .pluck()
    .get(id);
}

function addImage(flow: FlowTestContext, id: string): void {
  flow.app.addImage({id, width: 10, height: 10, bytes: 10, caption: null});
}

function imageIds(entry: LogEntry | null): string[] {
  return (entry?.images ?? []).map(image => image.id);
}

describe('updateEntry with to_version for food', () => {
  const edits: [string, Record<string, unknown>][] = [
    ['amount', {amount: 2}],
    ['food', {food_key: 'demo:3'}],
    ['kcal', {scale_to_kcal: 500}],
    ['nutrients', {nutrients: {protein_g: 40, micros: {iron_mg: 2}}}],
    ['meal', {meal: 'dinner'}],
    ['time', {eaten_at: '2026-12-27T11:10:00+05:30'}],
    ['name', {name: 'Invented stew'}],
    ['words', {exact_words: 'a new text'}],
    ['estimate', {estimate: true}],
  ];

  it.each(edits)('goes back after an edit of the %s', (_kind, edit) => {
    const flow = setupFlow();
    const before = logOne(flow);
    const changed = update(flow, {id: before.id, ...edit}).entry;
    expect(content(changed)).not.toEqual(content(before));

    const result = update(flow, {id: before.id, to_version: 1});
    expect(content(result.entry)).toEqual(content(before));
    expect(result.entry?.version).toBe(3);
    expect(result.water).toBeNull();
    expect(result.notes).toEqual([]);
    expect(result.days.map(day => day.food_day)).toEqual([DAY]);
    expect(() => updateEntryOutputSchema.parse(result)).not.toThrow();
  });

  it('gives both days after a move to a different day', () => {
    const flow = setupFlow();
    const before = logOne(flow);
    update(flow, {id: before.id, food_day: OTHER_DAY});
    const result = update(flow, {id: before.id, to_version: 1});
    expect(result.entry?.food_day).toBe(DAY);
    expect(result.days.map(day => day.food_day)).toEqual([OTHER_DAY, DAY]);
    expect(result.days.map(day => day.entry_count)).toEqual([0, 1]);
  });

  it('goes back two times, also to the state before the first time', () => {
    const flow = setupFlow();
    const first = logOne(flow);
    const second = update(flow, {id: first.id, amount: 2}).entry;
    const third = update(flow, {id: first.id, meal: 'dinner'}).entry;

    const toFirst = update(flow, {id: first.id, to_version: 1}).entry;
    expect(content(toFirst)).toEqual(content(first));
    const toSecond = update(flow, {id: first.id, to_version: 2}).entry;
    expect(content(toSecond)).toEqual(content(second));
    const toThird = update(flow, {id: first.id, to_version: 3}).entry;
    expect(content(toThird)).toEqual(content(third));
    expect(toThird?.version).toBe(6);
  });

  it('does not change a learned food name', () => {
    const flow = setupFlow();
    const before = logOne(flow, {food_key: 'demo:2', words: 'yellow stew'});
    update(flow, {id: before.id, food_key: 'demo:3', learn: true});
    const learned = () =>
      flow.main.prepare('SELECT * FROM learned_names ORDER BY words').all();
    const stored = learned();
    update(flow, {id: before.id, to_version: 1});
    expect(learned()).toEqual(stored);
  });
});

describe('updateEntry with to_version and images', () => {
  it('brings the old image list back in order', () => {
    const flow = setupFlow();
    addImage(flow, 'image:one');
    addImage(flow, 'image:two');
    addImage(flow, 'image:three');
    const before = logOne(flow, {
      food_key: 'demo:2',
      image_ids: ['image:two', 'image:one'],
    });
    update(flow, {id: before.id, image_ids: ['image:three']});

    const result = update(flow, {id: before.id, to_version: 1});
    expect(imageIds(result.entry)).toEqual(['image:two', 'image:one']);
    expect(result.notes).toEqual([]);
  });

  it('links a deleted image again and keeps it hidden', () => {
    const flow = setupFlow();
    addImage(flow, 'image:one');
    const before = logOne(flow, {
      food_key: 'demo:2',
      image_ids: ['image:one'],
    });
    update(flow, {id: before.id, image_ids: []});
    flow.app.deleteItem({id: 'image:one'});

    const result = update(flow, {id: before.id, to_version: 1});
    expect(imageIds(result.entry)).toEqual([]);
    expect(result.notes).toHaveLength(1);
    expect(result.notes[0]).toContain('image:one is deleted');

    flow.app.restoreItem({id: 'image:one'});
    const restored = update(flow, {id: before.id, exact_words: 'again'});
    expect(imageIds(restored.entry)).toEqual(['image:one']);
  });

  it('goes back without an image that is gone', () => {
    const flow = setupFlow();
    addImage(flow, 'image:one');
    addImage(flow, 'image:two');
    const before = logOne(flow, {
      food_key: 'demo:2',
      image_ids: ['image:one', 'image:two'],
    });
    update(flow, {id: before.id, image_ids: []});
    new SqliteImageService(flow.main, flow.clock).purge(['image:one']);

    const result = update(flow, {id: before.id, to_version: 1});
    expect(imageIds(result.entry)).toEqual(['image:two']);
    expect(result.notes).toHaveLength(1);
    expect(result.notes[0]).toContain('image:one is gone');
  });
});

describe('updateEntry with to_version for water', () => {
  it('restores the water and gives both days', () => {
    const flow = setupFlow();
    const before = logWater(flow);
    update(flow, {
      id: before.id,
      amount: 2,
      unit: 'glass',
      food_day: OTHER_DAY,
      exact_words: 'two glasses',
    });

    const result = update(flow, {id: before.id, to_version: 1, version: 2});
    expect(content(result.water)).toEqual(content(before));
    expect(result.water?.version).toBe(3);
    expect(result.entry).toBeNull();
    expect(result.days.map(day => day.food_day)).toEqual([OTHER_DAY, DAY]);
    expect(() => updateEntryOutputSchema.parse(result)).not.toThrow();
  });
});

describe('updateEntry with to_version refusals', () => {
  it.each([
    ['amount', {amount: 2}],
    ['eaten_at', {eaten_at: null}],
    ['estimate', {estimate: false}],
    ['image_ids', {image_ids: []}],
  ])('refuses the field %s with to_version', (name, field) => {
    const flow = setupFlow();
    const entry = logOne(flow);
    update(flow, {id: entry.id, amount: 3});
    const error = crumbError(() =>
      update(flow, {id: entry.id, to_version: 1, ...field}),
    );
    expect(error?.code).toBe('invalid_input');
    expect(error?.message).toContain(name);
    expect(storedVersion(flow, entry.id)).toBe(2);
  });

  it('gives not_found for a version that does not exist', () => {
    const flow = setupFlow();
    const entry = logOne(flow);
    const first = crumbError(() => update(flow, {id: entry.id, to_version: 2}));
    expect(first?.code).toBe('not_found');
    expect(first?.message).toContain('It has no old version.');
    update(flow, {id: entry.id, amount: 2});
    const later = crumbError(() => update(flow, {id: entry.id, to_version: 9}));
    expect(later?.code).toBe('not_found');
    expect(later?.message).toContain('from 1 to 1');
    expect(later?.message).toContain('0.10.0');
  });

  it('refuses the present version and writes nothing', () => {
    const flow = setupFlow();
    const entry = logOne(flow);
    update(flow, {id: entry.id, amount: 2});
    expect(errorCode(() => update(flow, {id: entry.id, to_version: 2}))).toBe(
      'invalid_input',
    );
    expect(
      flow.main.prepare('SELECT COUNT(*) FROM entry_versions').pluck().get(),
    ).toBe(1);
  });

  it('checks the ID, then the deleted state, then the version', () => {
    const flow = setupFlow();
    const entry = logOne(flow);
    expect(
      errorCode(() => update(flow, {id: 'entry:nothing', to_version: 1})),
    ).toBe('not_found');
    expect(
      errorCode(() => update(flow, {id: 'water:nothing', to_version: 1})),
    ).toBe('not_found');
    update(flow, {id: entry.id, amount: 2});
    expect(
      errorCode(() => update(flow, {id: entry.id, to_version: 9, version: 1})),
    ).toBe('version_conflict');
    flow.app.deleteItem({id: entry.id});
    expect(
      errorCode(() => update(flow, {id: entry.id, to_version: 1, version: 1})),
    ).toBe('deleted');
  });

  it('refuses deleted water', () => {
    const flow = setupFlow();
    const water = logWater(flow);
    update(flow, {id: water.id, amount: 300});
    flow.app.deleteItem({id: water.id});
    expect(errorCode(() => update(flow, {id: water.id, to_version: 1}))).toBe(
      'deleted',
    );
  });
});

describe('updateEntry with to_version and a repeat key', () => {
  it('gives the first answer again and writes one time', () => {
    const flow = setupFlow();
    const entry = logOne(flow);
    update(flow, {id: entry.id, amount: 2});
    const call = {
      id: entry.id,
      to_version: 1,
      version: 2,
      repeat_key: 'back-1',
    };
    const first = update(flow, call);
    const repeat = update(flow, call);
    expect(repeat).toEqual(first);
    expect(repeat.entry?.version).toBe(3);
    expect(storedVersion(flow, entry.id)).toBe(3);
  });

  it('restores an own food entry as it was after the food changed', () => {
    const flow = setupFlow();
    const food = flow.app.saveFood(
      saveFoodInputSchema.parse({
        name: 'Invented bar',
        basis: 'per_serving',
        nutrients: {kcal: 100},
      }),
    );
    const before = logOne(flow, {food_key: food.food_key});
    update(flow, {id: before.id, food_key: 'demo:2', grams: 100});
    const result = update(flow, {id: before.id, to_version: 1});
    expect(content(result.entry)).toEqual(content(before));
  });
});
