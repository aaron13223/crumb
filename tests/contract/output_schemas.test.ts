/**
 * @fileoverview Each tool gives an answer that agrees with its advertised
 * output schema. The official client examines each answer after `tools/list`.
 */
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {TOOLS} from '../../src/mcp/tools.ts';
import {startCrumb} from './clients.ts';

const PAST = '2026-12-20';
const EMPTY = '2026-12-21';

describe('advertised output schemas', () => {
  let crumb: Awaited<ReturnType<typeof startCrumb>>;
  const called = new Set<string>();

  beforeAll(async () => {
    crumb = await startCrumb('MCP');
  });
  afterAll(() => crumb.close());

  /** Calls a tool that has to work. The client throws on a schema error. */
  async function ok(
    tool: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const answer = await crumb.write.call(tool, args);
    expect(answer.error).toBe('');
    called.add(tool);
    return answer.data as Record<string, unknown>;
  }

  it('accepts an answer of each tool, also with null values', async () => {
    // A day without data and without a status.
    await ok('get_log', {from: EMPTY});
    await ok('get_metrics', {from: EMPTY, to: EMPTY, compare: 'previous'});
    await ok('set_day', {food_day: EMPTY, status: null});
    await ok('set_day', {food_day: EMPTY, status: 'fast'});
    await ok('set_goal', {});

    await ok('search_food', {query: 'banana'});
    const logged = await ok('log_food', {
      food_day: PAST,
      meal: 'lunch',
      items: [{name: 'Test Snack', nutrients: {kcal: 100}}],
    });
    const [entry] = logged['entries'] as {id: string}[];
    const id = entry?.id;
    await ok('log_food', {
      food_day: PAST,
      meal: 'lunch',
      items: [{words: 'mystery laddu'}],
    });
    await ok('log_water', {amount: 1, unit: 'glass', food_day: PAST});
    await ok('update_entry', {id, eaten_at: null});
    await ok('copy_entries', {from_day: PAST, to_day: '2026-12-22'});

    await ok('set_goal', {
      goals: [
        {metric: 'kcal', kind: 'target', amount: 2000, start_date: PAST},
        {metric: 'protein_g', kind: 'minimum', amount: 50, start_date: PAST},
        {metric: 'water_ml', kind: 'minimum', amount: null},
      ],
    });
    for (const view of ['entries', 'day', 'week', 'month']) {
      await ok('get_log', {from: PAST, to: '2026-12-26', view});
    }
    const range = {from: PAST, to: '2026-12-26'};
    await ok('get_metrics', {...range, compare: 'previous'});
    await ok('get_metrics', {...range, group_by: 'meal'});
    await ok('get_metrics', {
      ...range,
      group_by: 'food',
      nutrients: ['protein_g'],
    });

    const own = await ok('save_food', {
      name: 'Home Mix',
      basis: 'per_100g',
      nutrients: {kcal: 400},
    });
    await ok('save_recipe', {
      name: 'Test Bowl',
      ingredients: [{name: 'Secret Powder', nutrients: {kcal: 40}}],
    });
    await ok('save_meal', {name: 'Usual Plate', items: [{food_key: 'demo:1'}]});
    await ok('save_menu_item', {
      restaurant: {name: 'Test Diner'},
      name: 'Zapper Wrap',
      sizes: [{label: 'Regular', nutrients: {kcal: 450}}],
    });
    await ok('get_item', {id: own['id']});
    await ok('get_item', {id});
    await ok('get_item', {list: 'recipe'});
    await ok('save_settings', {});
    await ok('delete_item', {id});
    await ok('get_item', {id});
    await ok('get_log', {
      from: PAST,
      view: 'entries',
      include_deleted: true,
    });
    await ok('restore_item', {id});
    await ok('list_sources', {});

    expect([...called].sort()).toEqual(TOOLS.map(tool => tool.name).sort());
  });
});
