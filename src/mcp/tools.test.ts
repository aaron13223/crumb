import {Client, InMemoryTransport} from '@modelcontextprotocol/client';
import {McpServer} from '@modelcontextprotocol/server';
import {describe, expect, it} from 'vitest';
import {z} from 'zod';
import {getItemInputSchema} from '../schemas/items.ts';
import {logFoodInputSchema, setGoalInputSchema} from '../schemas/log.ts';
import {saveRecipeInputSchema} from '../schemas/recipes.ts';
import {saveSettingsInputSchema} from '../schemas/settings.ts';
import {advertisedOutputSchema} from './output_schema.ts';
import {strictSchema} from './strict_schema.ts';
import {TOOLS} from './tools.ts';

const NAMES = [
  'search_food',
  'get_item',
  'log_food',
  'log_water',
  'update_entry',
  'copy_entries',
  'get_log',
  'get_metrics',
  'save_food',
  'save_recipe',
  'save_meal',
  'save_menu_item',
  'set_goal',
  'set_day',
  'save_settings',
  'delete_item',
  'restore_item',
  'list_sources',
];

function descriptionOf(name: string): string {
  const tool = TOOLS.find(item => item.name === name);
  if (tool === undefined) throw new Error(`Missing tool ${name}.`);
  return tool.description;
}

describe('tool table', () => {
  it('has exactly the 18 required tools with all hints set', () => {
    expect(TOOLS.map(tool => tool.name)).toEqual(NAMES);
    expect(TOOLS.map(tool => tool.name)).not.toContain('import_log');
    for (const tool of TOOLS) {
      expect(tool.title.length).toBeGreaterThan(0);
      expect(tool.description.trim().split(/\s+/).length).toBeLessThanOrEqual(
        120,
      );
      expect(tool.inputSchema).toBeDefined();
      expect(tool.outputSchema).toBeDefined();
      expect(Object.keys(tool.annotations).sort()).toEqual([
        'destructiveHint',
        'idempotentHint',
        'openWorldHint',
        'readOnlyHint',
      ]);
    }
  });

  it('documents the rules a model cannot infer from the schema', () => {
    const logFood = descriptionOf('log_food');
    expect(logFood).toContain('Crumb writes nothing');
    expect(logFood).toContain('food_key');
    expect(logFood).toContain('words');
    expect(logFood).toContain('log_water');
    expect(logFood).toContain('null');
    expect(logFood).toContain('food_day');

    const logWater = descriptionOf('log_water');
    expect(logWater).toContain('plain water');
    expect(logWater.toLowerCase()).toContain('log_food');

    const saveRecipe = descriptionOf('save_recipe');
    expect(saveRecipe).toContain('version');

    const saveMenuItem = descriptionOf('save_menu_item');
    expect(saveMenuItem).toContain('estimate');
    expect(saveMenuItem).toContain('source');

    const saveSettings = descriptionOf('save_settings');
    expect(saveSettings).toContain('new entries only');
    expect(saveSettings).toContain('old entries');
    expect(saveSettings).toContain('empty call');

    const listSources = descriptionOf('list_sources');
    expect(listSources).toContain('license');
    expect(listSources).toContain('version');
    expect(listSources).toContain('priority');
  });
});

describe('strict input schemas', () => {
  it('rejects unknown keys in the top-level object', () => {
    const schema = strictSchema(getItemInputSchema);
    expect(schema.safeParse({list: 'own'}).success).toBe(true);
    expect(schema.safeParse({list: 'own', bogus: 1}).success).toBe(false);
  });

  it('rejects unknown keys in nested objects and arrays', () => {
    const log = strictSchema(logFoodInputSchema);
    expect(
      log.safeParse({
        items: [{words: 'dal', amount: 1}],
        food_day: '2026-12-27',
        meal: 'lunch',
      }).success,
    ).toBe(true);
    expect(
      log.safeParse({
        items: [{words: 'dal', bogus: 1}],
        food_day: '2026-12-27',
        meal: 'lunch',
      }).success,
    ).toBe(false);

    const recipe = strictSchema(saveRecipeInputSchema);
    expect(
      recipe.safeParse({name: 'Test', scale: {servings: 2, bogus: 1}}).success,
    ).toBe(false);

    const settings = strictSchema(saveSettingsInputSchema);
    expect(
      settings.safeParse({
        meal_times: [{time: '05:00', meal: 'breakfast', bogus: 1}],
      }).success,
    ).toBe(false);
  });

  it('keeps refinements after making objects strict', () => {
    const item = strictSchema(getItemInputSchema);
    expect(item.safeParse({id: 'own:testfood01', list: 'own'}).success).toBe(
      false,
    );

    const goal = strictSchema(setGoalInputSchema);
    expect(
      goal.safeParse({
        goals: [{metric: 'kcal', kind: 'target', amount: 2000, bogus: 1}],
      }).success,
    ).toBe(false);

    const recipe = strictSchema(saveRecipeInputSchema);
    expect(
      recipe.safeParse({name: 'Test', scale: {servings: 2, factor: 2}}).success,
    ).toBe(false);
  });

  it('gives an object JSON schema for a refined input schema', () => {
    const schema = strictSchema(getItemInputSchema);
    const json = schema['~standard'].jsonSchema.input({
      target: 'draft-2020-12',
    });
    expect(json['type']).toBe('object');
    expect(json['additionalProperties']).toBe(false);
    expect(Object.keys(json['properties'] as Record<string, unknown>)).toEqual(
      expect.arrayContaining(['id', 'list', 'include_deleted', 'limit']),
    );
  });
});

describe('refined schemas through the MCP SDK', () => {
  it('sends outputSchema for a refined schema and keeps input type object', async () => {
    const refinedInput = z
      .object({
        a: z.string().optional(),
        b: z.string().optional(),
      })
      .refine(i => (i.a === undefined) !== (i.b === undefined), {
        message: 'Give a or b, not both.',
      })
      .strict();
    const refinedOutput = z
      .object({ok: z.boolean()})
      .refine(value => value.ok, {message: 'ok must be true'});

    const server = new McpServer({name: 'probe', version: '1.0.0'});
    server.registerTool(
      'probe',
      {inputSchema: refinedInput, outputSchema: refinedOutput},
      () => ({
        content: [{type: 'text', text: '{"ok":true}'}],
        structuredContent: {ok: true},
      }),
    );
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({name: 'probe-client', version: '1.0.0'});
    await client.connect(clientTransport);
    try {
      const list = await client.listTools();
      const tool = list.tools[0];
      expect(tool?.inputSchema).toMatchObject({type: 'object'});
      expect(tool?.outputSchema).toMatchObject({type: 'object'});
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('advertises no descriptions in output schemas and keeps them in input', () => {
    const described = z.object({
      list: z.array(z.string().describe('Item.')).describe('List.'),
      nested: z.object({a: z.object({b: z.int()}).describe('A.')}),
    });
    const json = advertisedOutputSchema(described)['~standard'].jsonSchema;
    const options = {target: 'draft-2020-12'} as const;
    expect(JSON.stringify(json.output(options))).not.toContain('description');
    expect(JSON.stringify(json.input(options))).toContain('description');
  });

  it('keeps the full output validation when advertising a compact summary', async () => {
    const refinedOutput = z
      .object({ok: z.boolean()})
      .refine(value => value.ok, {message: 'ok must be true'});
    const advertised = advertisedOutputSchema(refinedOutput);
    const json = advertised['~standard'].jsonSchema.output({
      target: 'draft-2020-12',
    });
    expect(json['type']).toBe('object');

    const valid = await advertised['~standard'].validate({ok: true});
    expect(valid).toMatchObject({value: {ok: true}});
    const invalid = await advertised['~standard'].validate({ok: false});
    expect('issues' in invalid && invalid.issues?.[0]?.message).toBe(
      'ok must be true',
    );
  });
});
