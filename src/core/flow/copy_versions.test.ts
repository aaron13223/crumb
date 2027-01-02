import {describe, expect, it} from 'vitest';
import {
  copyEntriesInputSchema,
  getLogInputSchema,
  logFoodInputSchema,
  logWaterInputSchema,
  updateEntryInputSchema,
} from '../../schemas/log.ts';
import {saveMealInputSchema} from '../../schemas/recipes.ts';
import {crumbError, errorCode, setupFlow} from './test_helpers.ts';

const DAY = '2026-12-27';
const NEXT = '2026-12-28';

type Context = ReturnType<typeof setupFlow>;
type FlowApp = Context['app'];

function copy(app: FlowApp, data: Record<string, unknown>) {
  return app.copyEntries(copyEntriesInputSchema.parse(data));
}

function logFood(app: FlowApp, data: Record<string, unknown>) {
  return app.logFood(
    logFoodInputSchema.parse({food_day: DAY, meal: 'lunch', ...data}),
  );
}

function logDal(app: FlowApp, data: Record<string, unknown> = {}) {
  const [entry] = logFood(app, {
    items: [{food_key: 'demo:2', amount: 1, unit: 'katori'}],
    ...data,
  }).entries;
  if (entry === undefined) throw new Error('Nothing was logged.');
  return entry;
}

function logWater(app: FlowApp, repeatKey?: string) {
  return app.logWater(
    logWaterInputSchema.parse({
      amount: 1,
      unit: 'glass',
      food_day: DAY,
      ...(repeatKey === undefined ? {} : {repeat_key: repeatKey}),
    }),
  ).entry;
}

function update(app: FlowApp, data: Record<string, unknown>) {
  return app.updateEntry(updateEntryInputSchema.parse(data));
}

function logMeal(app: FlowApp) {
  const saved = app.saveMeal(
    saveMealInputSchema.parse({
      name: 'Lunch box',
      items: [
        {food_key: 'demo:1', amount: 1, unit: 'katori'},
        {food_key: 'demo:2', amount: 2, unit: 'katori'},
      ],
    }),
  );
  return logFood(app, {
    items: [{food_key: saved.id}],
    repeat_key: 'meal-log',
  }).entries;
}

function addImage({main}: Context, id: string): string {
  main
    .prepare(
      `INSERT INTO images (id, width, height, bytes, created_at, updated_at)
       VALUES (?, 1, 1, 1, ?, ?)`,
    )
    .run(id, '2026-12-27T00:00:00.000Z', '2026-12-27T00:00:00.000Z');
  return id;
}

function countEntries({main}: Context): unknown {
  return main.prepare('SELECT count(*) FROM log_entries').pluck().get();
}

describe('copy_entries with entries', () => {
  it('copies old versions of a saved meal after change, move and delete', () => {
    const {app} = setupFlow();
    const [first, second] = logMeal(app);
    if (first === undefined || second === undefined) throw new Error('empty');
    update(app, {id: first.id, amount: 3, food_day: NEXT, meal: 'dinner'});
    app.deleteItem({id: second.id});
    const request = {
      entries: [
        {id: first.id, version: 1},
        {id: second.id, version: 1},
      ],
      to_day: '2026-12-30',
      repeat_key: 'copy-meal',
    };
    const result = copy(app, request);

    expect(result.entries).toMatchObject(
      [first, second].map((old, item) => ({
        food_day: '2026-12-30',
        meal: 'lunch',
        name: old.name,
        amount: old.amount,
        grams: old.grams,
        nutrients: old.nutrients,
        logged_from: old.logged_from,
        version: 1,
        deleted: false,
        made_by: {repeat_key: 'copy-meal', item},
      })),
    );
    const groups = new Set(result.entries.map(entry => entry.log_group));
    expect(groups.size).toBe(1);
    expect(groups.has(first.log_group)).toBe(false);
    expect(result.notes).toEqual([]);
    expect(copy(app, request)).toEqual(result);
    expect(result.day.entry_count).toBe(2);
  });

  it('copies food and water together, each with its position', () => {
    const {app} = setupFlow();
    const food = logDal(app);
    const water = logWater(app);
    const result = copy(app, {
      entries: [
        {id: water.id, version: 1},
        {id: food.id, version: 1},
      ],
      to_day: NEXT,
      repeat_key: 'mixed',
    });
    expect(result.water).toMatchObject([
      {ml: 250, food_day: NEXT, made_by: {repeat_key: 'mixed', item: 0}},
    ]);
    expect(result.entries[0]?.made_by).toEqual({repeat_key: 'mixed', item: 1});
  });

  it('uses the times of a single entry', () => {
    const {app} = setupFlow();
    const food = logDal(app);
    const entries = [{id: food.id, version: 1}];
    expect(copy(app, {entries, to_day: NEXT}).entries[0]).toMatchObject({
      eaten_at: '2026-12-28T13:30:00+05:30',
      time_assumed: true,
    });
    const sent = copy(app, {
      entries,
      to_meal: 'dinner',
      eaten_at: '2026-12-27T20:00:00+05:30',
    });
    expect(sent.entries[0]).toMatchObject({
      meal: 'dinner',
      eaten_at: '2026-12-27T20:00:00+05:30',
      time_assumed: false,
    });
  });

  it('gives a duplicate note only while the original is there', () => {
    const {app} = setupFlow();
    const food = logDal(app);
    const entries = [{id: food.id, version: 1}];
    expect(copy(app, {entries}).notes).toEqual([
      `Possible duplicate of ${food.id}`,
    ]);
    app.deleteItem({id: food.id});
    expect(copy(app, {entries}).notes).toEqual([]);
  });

  it('takes the pictures of the version and names deleted and gone ones', () => {
    const context = setupFlow();
    const {app, main} = context;
    const kept = addImage(context, 'image:kept000001');
    const hidden = addImage(context, 'image:hidden0001');
    const gone = addImage(context, 'image:gone000001');
    const later = addImage(context, 'image:later00001');
    const food = logDal(app, {image_ids: [kept, hidden, gone]});
    update(app, {id: food.id, image_ids: [later]});
    app.deleteItem({id: hidden});
    main.prepare('DELETE FROM images WHERE id = ?').run(gone);

    const result = copy(app, {
      entries: [{id: food.id, version: 1}],
      to_day: NEXT,
    });
    expect(result.entries[0]?.images.map(image => image.id)).toEqual([kept]);
    expect(result.notes).toEqual([
      expect.stringContaining(`${hidden} is deleted`),
      expect.stringContaining(`${gone} is gone`),
    ]);
  });

  it('writes nothing after one error and names the position', () => {
    const context = setupFlow();
    const {app} = context;
    const food = logDal(app);
    const other = logDal(app);
    app.deleteItem({id: other.id});
    const good = {id: food.id, version: 1};
    const failure = (second: {id: string; version: number}) =>
      crumbError(() => copy(app, {entries: [good, second], to_day: NEXT}));

    const deleted = failure({id: other.id, version: 2});
    expect(deleted?.code).toBe('deleted');
    expect(deleted?.message).toMatch(/^entries\[1\]: .*before the delete/);
    const missing = failure({id: other.id, version: 9});
    expect(missing?.code).toBe('not_found');
    expect(missing?.message).toContain('It is at version 2.');
    expect(failure({id: 'water:missing00', version: 1})?.code).toBe(
      'not_found',
    );
    expect(countEntries(context)).toBe(2);
  });

  it('refuses a bad choice and says how to correct it', () => {
    const parse = (data: Record<string, unknown>) =>
      copyEntriesInputSchema.safeParse(data).error?.issues[0]?.message;
    const one = {id: 'entry:testentry1', version: 1};
    expect(parse({})).toContain('exactly one of');
    expect(parse({entries: [one], entry_id: one.id})).toContain('exactly one');
    expect(parse({entries: []})).toBe('Send 1 to 50 entries.');
    const many = Array.from({length: 51}, (_value, index) => ({
      id: `entry:testentry${index}`,
      version: 1,
    }));
    expect(parse({entries: many})).toBe('Send 1 to 50 entries.');
    expect(parse({entries: [one, {...one, version: 2}]})).toContain(
      'Send each ID one time',
    );
  });

  it('adds no default to a request, so an old repeat key still works', () => {
    expect(
      copyEntriesInputSchema.parse({entry_id: 'entry:testentry1'}),
    ).toEqual({entry_id: 'entry:testentry1', include_water: false});
  });
});

describe('made_by', () => {
  it('tells apart two equal foods of two calls in get_log', () => {
    const {app} = setupFlow();
    logDal(app, {repeat_key: 'one'});
    logDal(app, {repeat_key: 'two'});
    logDal(app);
    const log = app.getLog(getLogInputSchema.parse({from: DAY}));
    expect(log.entries.map(entry => entry.made_by)).toEqual([
      {repeat_key: 'one', item: 0},
      {repeat_key: 'two', item: 0},
      null,
    ]);
  });

  it('has the position of the item, also for each entry of a meal', () => {
    const {app} = setupFlow();
    expect(logMeal(app).map(entry => entry.made_by?.item)).toEqual([0, 0]);
    const item = {food_key: 'demo:2', amount: 1, unit: 'katori'};
    const two = logFood(app, {items: [item, item], repeat_key: 'two-items'});
    expect(two.entries.map(entry => entry.made_by?.item)).toEqual([0, 1]);
  });

  it('is on water, and a copy gets the call that made it', () => {
    const {app} = setupFlow();
    const water = logWater(app, 'water-key');
    expect(water.made_by).toEqual({repeat_key: 'water-key', item: 0});
    const food = logDal(app, {repeat_key: 'food-key'});
    expect(
      app.getLog(getLogInputSchema.parse({from: DAY})).water[0]?.made_by,
    ).toEqual(water.made_by);

    const single = copy(app, {entry_id: food.id, repeat_key: 'one-copy'});
    expect(single.entries[0]?.made_by).toEqual({
      repeat_key: 'one-copy',
      item: 0,
    });
    const day = copy(app, {
      from_day: DAY,
      to_day: NEXT,
      include_water: true,
      repeat_key: 'day-copy',
    });
    for (const entry of [...day.entries, ...day.water]) {
      expect(entry.made_by).toEqual({repeat_key: 'day-copy', item: null});
    }
    expect(copy(app, {entry_id: food.id}).entries[0]?.made_by).toBeNull();
  });

  it('stays after an edit and after to_version', () => {
    const {app} = setupFlow();
    const food = logDal(app, {repeat_key: 'stays'});
    const made = {repeat_key: 'stays', item: 0};
    const edited = update(app, {id: food.id, amount: 2, repeat_key: 'edit'});
    expect(edited.entry?.made_by).toEqual(made);
    const back = update(app, {id: food.id, to_version: 1});
    expect(back.entry?.made_by).toEqual(made);
    expect(errorCode(() => copy(app, {entry_id: food.id}))).toBeUndefined();
  });
});

describe('copy_entries of a day', () => {
  it('skips deleted entries, and gives each group of the day a new group', () => {
    const {app} = setupFlow();
    const [first] = logMeal(app);
    const deleted = logDal(app);
    const single = logDal(app);
    app.deleteItem({id: deleted.id});
    const {entries} = copy(app, {from_day: DAY, to_day: NEXT});
    expect(entries).toHaveLength(3);
    const groups = entries.map(entry => entry.log_group);
    expect(new Set(groups).size).toBe(2);
    expect(groups).not.toContain(first?.log_group);
    expect(groups).not.toContain(single.log_group);
  });
});
