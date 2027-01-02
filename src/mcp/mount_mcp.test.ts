import type {OpenAPIHono} from '@hono/zod-openapi';
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  FixedClock,
  foodItem,
  memoryMain,
  nutrients,
} from '../../tests/fixtures/core.ts';
import {SqliteTokenService} from '../auth/token_service.ts';
import {CrumbError} from '../core/contracts/errors.ts';
import {DEFAULT_USER_SETTINGS} from '../core/contracts/settings.ts';
import type {Crumb} from '../core/contracts/crumb.ts';
import type {OwnFood, SearchFoodOutput} from '../schemas/foods.ts';
import type {ImportLogOutput} from '../schemas/import_log.ts';
import type {GetItemOutput, RemoveOutput} from '../schemas/items.ts';
import type {
  CopyEntriesOutput,
  DaySummary,
  GetLogOutput,
  Goal,
  LogEntry,
  LogFoodOutput,
  LogWaterOutput,
  SetGoalOutput,
  UpdateEntryOutput,
  WaterEntry,
} from '../schemas/log.ts';
import type {
  Ingredient,
  Recipe,
  SavedMeal,
  SaveRecipeOutput,
} from '../schemas/recipes.ts';
import type {MenuItem} from '../schemas/restaurants.ts';
import {createApp} from '../server/app.ts';
import type {AppEnv} from '../server/app.ts';
import {loadConfig} from '../server/config.ts';
import {mountMcp} from './mount_mcp.ts';

const NOW = '2026-12-27T08:00:00.000Z';
const TOOL_NAMES = [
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
] as const;

const dbs: ReturnType<typeof memoryMain>[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});

function portion() {
  return {grams: 150, servings: null, known: true, assumed: null};
}

function logEntry(changes: Partial<LogEntry> = {}): LogEntry {
  return {
    id: 'entry:testentry1',
    food_day: '2026-12-27',
    eaten_at: '2026-12-27T13:05:00+05:30',
    meal: 'lunch',
    name: 'Dal',
    amount: 1,
    unit: 'katori',
    grams: 150,
    nutrients: nutrients({kcal: 110}),
    food_key: 'demo:1',
    source: 'catalog',
    exact_words: 'dal',
    flags: [],
    images: [],
    logged_from: null,
    log_group: null,
    made_by: null,
    time_assumed: false,
    version: 1,
    deleted: false,
    created_at: NOW,
    updated_at: NOW,
    ...changes,
  };
}

function waterEntry(changes: Partial<WaterEntry> = {}): WaterEntry {
  return {
    id: 'water:testwater1',
    food_day: '2026-12-27',
    eaten_at: '2026-12-27T13:05:00+05:30',
    ml: 250,
    exact_words: 'one glass',
    made_by: null,
    time_assumed: false,
    version: 1,
    deleted: false,
    created_at: NOW,
    updated_at: NOW,
    ...changes,
  };
}

function daySummary(): DaySummary {
  return {
    food_day: '2026-12-27',
    entry_count: 1,
    total: {nutrients: nutrients({kcal: 110}), missing: []},
    water_ml: 250,
    goals: [],
    status: null,
    status_version: 0,
  };
}

function goal(): Goal {
  return {
    metric: 'kcal',
    kind: 'target',
    amount: 2000,
    start_date: '2026-12-27',
  };
}

function ingredient(): Ingredient {
  return {
    id: 'line:testline1',
    food_key: 'demo:1',
    name: 'Dal',
    amount: 1,
    unit: 'katori',
    grams: 150,
    state: null,
    note: null,
    group: null,
    nutrients: nutrients({kcal: 110}),
    estimate: false,
  };
}

function recipe(): Recipe {
  return {
    id: 'recipe:testrecipe1',
    version: 1,
    name: 'Test Recipe',
    aliases: [],
    ingredients: [ingredient()],
    steps: ['Mix.'],
    prep_min: 5,
    cook_min: 10,
    total_min: 15,
    servings: 2,
    cooked_grams: 300,
    tags: [],
    notes: null,
    source_url: null,
    links: [],
    import_key: null,
    total: {nutrients: nutrients({kcal: 220}), missing: []},
    per_serving: nutrients({kcal: 110}),
    per_100g: nutrients({kcal: 73.333}),
    images: [],
    times_logged: 0,
    last_logged: null,
    deleted: false,
    created_at: NOW,
    updated_at: NOW,
  };
}

function savedMeal(): SavedMeal {
  return {
    id: 'meal:testmeal1',
    version: 1,
    name: 'Usual Breakfast',
    aliases: [],
    items: [ingredient()],
    notes: null,
    total: {nutrients: nutrients({kcal: 110}), missing: []},
    images: [],
    times_logged: 0,
    last_logged: null,
    deleted: false,
    created_at: NOW,
    updated_at: NOW,
  };
}

function ownFood(changes: Partial<OwnFood> = {}): OwnFood {
  return {
    ...foodItem(),
    id: 'own:testfood01',
    version: 1,
    replaces: null,
    source_url: null,
    images: [],
    times_logged: 0,
    last_logged: null,
    deleted: false,
    created_at: NOW,
    updated_at: NOW,
    ...changes,
  };
}

function menuItem(): MenuItem {
  return {
    id: 'menu:test-rest/test-item',
    restaurant: 'Test Restaurant',
    name: 'Test Item',
    aliases: [],
    category: null,
    allergens: null,
    active: true,
    sizes: [],
  };
}

function searchOutput(): SearchFoodOutput {
  return {
    query: 'dal',
    sure: true,
    not_sure_because: [],
    candidates: [
      {
        food: foodItem(),
        match: 'exact',
        portion: portion(),
        nutrients: nutrients({kcal: 150}),
        warnings: [],
      },
    ],
    past_foods: [],
  };
}

function removeOutput(deleted: boolean): RemoveOutput {
  return {
    id: 'entry:testentry1',
    deleted,
    changed: true,
    name: 'Dal',
    version: 2,
    day: daySummary(),
  };
}

const IMAGE: ReturnType<Crumb['getImage']> = {
  id: 'image:testimage01',
  width: 10,
  height: 20,
  bytes: 30,
  caption: 'Test image',
  deleted: false,
  created_at: NOW,
  updated_at: NOW,
};

const SETTINGS_OUTPUT: ReturnType<Crumb['getSettings']> = {
  ...DEFAULT_USER_SETTINGS,
  time_zone: 'Asia/Kolkata',
  glass_ml: 250,
  bottle_ml: 750,
};

type CrumbMethod = keyof Crumb;
type CrumbOutputs = {
  [K in CrumbMethod]: ReturnType<Crumb[K]>;
};

const REST_ONLY_METHODS: readonly CrumbMethod[] = [
  'getSettings',
  'getGoals',
  'importLog',
  'addImage',
  'repeatImage',
  'getImage',
  'updateImage',
  'expiredImages',
  'purgeImages',
  'imageIds',
];

const DEFAULT_OUTPUTS: CrumbOutputs = {
  searchFood: searchOutput(),
  getItem: {food: foodItem(), total: 1} satisfies GetItemOutput,
  logFood: {
    logged: true,
    entries: [logEntry()],
    unsure: [],
    assumed: [],
    item_assumed: [{index: 0, assumed: []}],
    days: [daySummary()],
    notes: [],
    day: daySummary(),
  } satisfies LogFoodOutput,
  logWater: {
    entry: waterEntry(),
    assumed: [],
    notes: [],
    day: daySummary(),
  } satisfies LogWaterOutput,
  importLog: {
    written: true,
    dry_run: false,
    added: 0,
    already_there: 0,
    problems: 0,
    results: [],
    food_days: [],
  } satisfies ImportLogOutput,
  updateEntry: {
    entry: logEntry(),
    water: null,
    notes: [],
    days: [daySummary()],
  } satisfies UpdateEntryOutput,
  copyEntries: {
    entries: [logEntry()],
    water: [],
    notes: [],
    day: daySummary(),
  } satisfies CopyEntriesOutput,
  getLog: {
    from: '2026-12-27',
    to: '2026-12-27',
    entries: [],
    water: [],
    days: [],
    averages: [],
    next_cursor: null,
  } satisfies GetLogOutput,
  saveFood: ownFood(),
  saveRecipe: {
    recipe: recipe(),
    already_there: false,
    changes: [],
    not_refreshed: [],
  } satisfies SaveRecipeOutput,
  saveMeal: savedMeal(),
  saveMenuItem: menuItem(),
  setGoal: {goals: [goal()], history: [goal()]} satisfies SetGoalOutput,
  getGoals: {goals: [goal()], history: [goal()]},
  setDay: {
    food_day: '2026-12-26',
    status: 'complete',
    version: 1,
    entry_count: 1,
  },
  getMetrics: {
    from: '2026-12-20',
    to: '2026-12-26',
    log_start: {food: null, water: null},
    days: {
      in_period: 7,
      counted: 0,
      water_counted: 0,
      left_out: [],
      check_days: [],
    },
    previous: null,
    nutrients: [],
    groups: [],
    foods: null,
  },
  getSettings: SETTINGS_OUTPUT,
  saveSettings: SETTINGS_OUTPUT,
  deleteItem: removeOutput(true),
  restoreItem: removeOutput(false),
  listSources: {built_at: null, sources: []},
  addImage: IMAGE,
  repeatImage: null,
  getImage: IMAGE,
  updateImage: IMAGE,
  expiredImages: [],
  purgeImages: undefined,
  imageIds: [],
};

class FakeCrumb implements Crumb {
  readonly calls: CrumbMethod[] = [];
  readonly inputs = new Map<CrumbMethod, unknown>();
  private readonly overrides = new Map<
    CrumbMethod,
    (input: unknown) => unknown
  >();

  override(method: CrumbMethod, handler: (input: unknown) => unknown): void {
    this.overrides.set(method, handler);
  }

  private run<T>(method: CrumbMethod, input: unknown, fallback: T): T {
    this.calls.push(method);
    this.inputs.set(method, input);
    const handler = this.overrides.get(method);
    if (handler !== undefined) return handler(input) as T;
    return fallback;
  }

  searchFood(input: Parameters<Crumb['searchFood']>[0]) {
    return this.run('searchFood', input, DEFAULT_OUTPUTS.searchFood);
  }

  getItem(input: Parameters<Crumb['getItem']>[0]) {
    return this.run('getItem', input, DEFAULT_OUTPUTS.getItem);
  }

  logFood(input: Parameters<Crumb['logFood']>[0]) {
    return this.run('logFood', input, DEFAULT_OUTPUTS.logFood);
  }

  logWater(input: Parameters<Crumb['logWater']>[0]) {
    return this.run('logWater', input, DEFAULT_OUTPUTS.logWater);
  }

  importLog(input: Parameters<Crumb['importLog']>[0]) {
    return this.run('importLog', input, DEFAULT_OUTPUTS.importLog);
  }

  updateEntry(input: Parameters<Crumb['updateEntry']>[0]) {
    return this.run('updateEntry', input, DEFAULT_OUTPUTS.updateEntry);
  }

  copyEntries(input: Parameters<Crumb['copyEntries']>[0]) {
    return this.run('copyEntries', input, DEFAULT_OUTPUTS.copyEntries);
  }

  getLog(input: Parameters<Crumb['getLog']>[0]) {
    return this.run('getLog', input, DEFAULT_OUTPUTS.getLog);
  }

  saveFood(input: Parameters<Crumb['saveFood']>[0]) {
    return this.run('saveFood', input, DEFAULT_OUTPUTS.saveFood);
  }

  saveRecipe(input: Parameters<Crumb['saveRecipe']>[0]) {
    return this.run('saveRecipe', input, DEFAULT_OUTPUTS.saveRecipe);
  }

  saveMeal(input: Parameters<Crumb['saveMeal']>[0]) {
    return this.run('saveMeal', input, DEFAULT_OUTPUTS.saveMeal);
  }

  saveMenuItem(input: Parameters<Crumb['saveMenuItem']>[0]) {
    return this.run('saveMenuItem', input, DEFAULT_OUTPUTS.saveMenuItem);
  }

  setGoal(input: Parameters<Crumb['setGoal']>[0]) {
    return this.run('setGoal', input, DEFAULT_OUTPUTS.setGoal);
  }

  getGoals() {
    return this.run('getGoals', {}, DEFAULT_OUTPUTS.getGoals);
  }

  setDay(input: Parameters<Crumb['setDay']>[0]) {
    return this.run('setDay', input, DEFAULT_OUTPUTS.setDay);
  }

  getMetrics(input: Parameters<Crumb['getMetrics']>[0]) {
    return this.run('getMetrics', input, DEFAULT_OUTPUTS.getMetrics);
  }

  getSettings() {
    return this.run('getSettings', {}, DEFAULT_OUTPUTS.getSettings);
  }

  saveSettings(input: Parameters<Crumb['saveSettings']>[0]) {
    return this.run('saveSettings', input, DEFAULT_OUTPUTS.saveSettings);
  }

  deleteItem(input: Parameters<Crumb['deleteItem']>[0]) {
    return this.run('deleteItem', input, DEFAULT_OUTPUTS.deleteItem);
  }

  listSources() {
    return this.run('listSources', {}, DEFAULT_OUTPUTS.listSources);
  }

  restoreItem(input: Parameters<Crumb['restoreItem']>[0]) {
    return this.run('restoreItem', input, DEFAULT_OUTPUTS.restoreItem);
  }

  addImage(input: Parameters<Crumb['addImage']>[0]) {
    return this.run('addImage', input, DEFAULT_OUTPUTS.addImage);
  }

  repeatImage(input: Parameters<Crumb['repeatImage']>[0]) {
    return this.run('repeatImage', input, DEFAULT_OUTPUTS.repeatImage);
  }

  getImage(id: string) {
    return this.run('getImage', id, DEFAULT_OUTPUTS.getImage);
  }

  updateImage(input: Parameters<Crumb['updateImage']>[0]) {
    return this.run('updateImage', input, DEFAULT_OUTPUTS.updateImage);
  }

  expiredImages(now: Date) {
    return this.run('expiredImages', now, DEFAULT_OUTPUTS.expiredImages);
  }

  purgeImages(ids: readonly string[]) {
    return this.run('purgeImages', ids, DEFAULT_OUTPUTS.purgeImages);
  }

  imageIds() {
    return this.run('imageIds', {}, DEFAULT_OUTPUTS.imageIds);
  }
}

interface ToolCall {
  readonly name: (typeof TOOL_NAMES)[number];
  readonly method: CrumbMethod;
  readonly input: Record<string, unknown>;
}

const TOOL_CALLS: readonly ToolCall[] = [
  {name: 'search_food', method: 'searchFood', input: {query: 'dal'}},
  {name: 'get_item', method: 'getItem', input: {list: 'own'}},
  {
    name: 'log_food',
    method: 'logFood',
    input: {
      items: [{words: 'dal', amount: 1, unit: 'katori'}],
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T13:05:00+05:30',
      meal: 'lunch',
    },
  },
  {
    name: 'log_water',
    method: 'logWater',
    input: {
      amount: 1,
      unit: 'glass',
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T13:05:00+05:30',
    },
  },
  {
    name: 'update_entry',
    method: 'updateEntry',
    input: {id: 'entry:testentry1', eaten_at: null, name: 'Dal'},
  },
  {
    name: 'copy_entries',
    method: 'copyEntries',
    input: {entry_id: 'entry:testentry1', to_day: '2026-12-28'},
  },
  {name: 'get_log', method: 'getLog', input: {from: '2026-12-27'}},
  {
    name: 'get_metrics',
    method: 'getMetrics',
    input: {nutrients: ['kcal'], compare: 'previous'},
  },
  {
    name: 'save_food',
    method: 'saveFood',
    input: {
      name: 'Test Food',
      basis: 'per_100g',
      nutrients: {kcal: 100, protein_g: null},
      serving_weights: [{unit: 'piece', grams: 50}],
    },
  },
  {
    name: 'save_recipe',
    method: 'saveRecipe',
    input: {
      name: 'Test Recipe',
      ingredients: [
        {name: 'Dal', amount: 1, unit: 'katori', nutrients: {kcal: 110}},
      ],
    },
  },
  {
    name: 'save_meal',
    method: 'saveMeal',
    input: {
      name: 'Usual Breakfast',
      items: [{name: 'Dal', amount: 1, unit: 'katori'}],
    },
  },
  {
    name: 'save_menu_item',
    method: 'saveMenuItem',
    input: {
      restaurant: {name: 'Test Restaurant'},
      name: 'Test Item',
      sizes: [
        {
          label: 'Regular',
          nutrients: {kcal: 300},
          source: {kind: 'official', checked_on: '2026-12-27'},
        },
      ],
    },
  },
  {
    name: 'set_goal',
    method: 'setGoal',
    input: {
      goals: [
        {
          metric: 'kcal',
          kind: 'target',
          amount: 2000,
          start_date: '2026-12-27',
        },
      ],
    },
  },
  {
    name: 'set_day',
    method: 'setDay',
    input: {food_day: '2026-12-26', status: 'complete'},
  },
  {
    name: 'save_settings',
    method: 'saveSettings',
    input: {day_start: '01:00'},
  },
  {name: 'delete_item', method: 'deleteItem', input: {id: 'entry:testentry1'}},
  {
    name: 'restore_item',
    method: 'restoreItem',
    input: {id: 'entry:testentry1'},
  },
  {name: 'list_sources', method: 'listSources', input: {}},
];

const EXPECTED_HINTS: Record<string, Record<string, boolean>> = {
  search_food: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  get_item: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  log_food: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  log_water: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  update_entry: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  copy_entries: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  get_log: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  get_metrics: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  set_day: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  save_food: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  },
  save_recipe: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  },
  save_meal: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  },
  save_menu_item: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  set_goal: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  save_settings: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  delete_item: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  restore_item: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  list_sources: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

function makeApp(crumb: Crumb) {
  const db = memoryMain();
  dbs.push(db);
  const tokens = new SqliteTokenService(db, new FixedClock());
  const app = createApp({
    config: loadConfig({CRUMB_ALLOWED_HOSTS: 'localhost'}),
    tokens,
    health: () => ({ok: true}),
    mount: app => mountMcp(app, crumb),
  });
  return {
    app,
    readToken: tokens.issue('reader', 'read').token,
    writeToken: tokens.issue('writer', 'write').token,
  };
}

async function connect(
  app: OpenAPIHono<AppEnv>,
  token: string,
): Promise<Client> {
  const client = new Client({name: 'crumb-test', version: '1.0.0'});
  const transport = new StreamableHTTPClientTransport(
    new URL('http://localhost/mcp'),
    {
      fetch: async (input, init) => {
        const request =
          input instanceof Request ? input : new Request(input, init);
        request.headers.set('host', 'localhost');
        return app.request(request);
      },
      requestInit: {headers: {Authorization: `Bearer ${token}`}},
    },
  );
  await client.connect(transport);
  return client;
}

type ToolResult = Awaited<ReturnType<Client['callTool']>>;
type ToolList = Awaited<ReturnType<Client['listTools']>>;

function textOf(result: ToolResult): string {
  const block = result.content[0];
  if (block === undefined || block.type !== 'text') {
    throw new Error('Expected a text content block.');
  }
  return block.text;
}

function toolNamed(list: ToolList, name: string) {
  const tool = list.tools.find(item => item.name === name);
  if (tool === undefined) throw new Error(`Tool ${name} is missing.`);
  return tool;
}

describe('tools/list', () => {
  it('shows all 18 tools with schemas and hints under 60 KB', async () => {
    const fake = new FakeCrumb();
    const {app, writeToken} = makeApp(fake);
    const client = await connect(app, writeToken);
    try {
      const list = await client.listTools();
      expect(list.tools.map(tool => tool.name)).toEqual([...TOOL_NAMES]);

      for (const tool of list.tools) {
        expect(tool.title).toBeTruthy();
        expect(tool.description?.trim().length ?? 0).toBeGreaterThan(0);
        expect(
          tool.description?.trim().split(/\s+/).length ?? 0,
        ).toBeLessThanOrEqual(120);
        expect(tool.inputSchema).toMatchObject({type: 'object'});
        expect(tool.outputSchema).toMatchObject({type: 'object'});
        expect(tool.annotations).toEqual(EXPECTED_HINTS[tool.name]);
      }

      const getItem = toolNamed(list, 'get_item');
      const getItemInput = getItem.inputSchema as {
        type?: string;
        additionalProperties?: boolean;
        properties?: Record<string, unknown>;
      };
      expect(getItemInput.type).toBe('object');
      expect(getItemInput.additionalProperties).toBe(false);
      expect(getItemInput.properties?.['id']).toBeDefined();
      expect(getItemInput.properties?.['list']).toBeDefined();
      const getItemOutput = getItem.outputSchema as {
        type?: string;
        properties?: Record<string, unknown>;
      };
      expect(getItemOutput.type).toBe('object');
      expect(Object.keys(getItemOutput.properties ?? {})).toEqual(
        expect.arrayContaining([
          'food',
          'own_foods',
          'recipes',
          'saved_meals',
          'menu_items',
          'entry',
          'water',
          'total',
        ]),
      );

      const copyEntries = toolNamed(list, 'copy_entries');
      expect(copyEntries.inputSchema).toMatchObject({
        type: 'object',
        additionalProperties: false,
      });

      const logFood = toolNamed(list, 'log_food');
      const logFoodOutput = logFood.outputSchema as {
        properties?: Record<string, unknown>;
      };
      expect(Object.keys(logFoodOutput.properties ?? {})).toEqual(
        expect.arrayContaining([
          'logged',
          'entries',
          'unsure',
          'day',
          'days',
          'item_assumed',
        ]),
      );

      const saveSettings = toolNamed(list, 'save_settings');
      expect(saveSettings.title).toBe('Save settings');
      expect(saveSettings.inputSchema).toMatchObject({
        type: 'object',
        additionalProperties: false,
      });
      const saveSettingsOutput = saveSettings.outputSchema as {
        type?: string;
        properties?: Record<string, unknown>;
      };
      expect(saveSettingsOutput.type).toBe('object');
      expect(Object.keys(saveSettingsOutput.properties ?? {})).toEqual(
        expect.arrayContaining(['meal_times', 'day_start']),
      );

      const listSources = toolNamed(list, 'list_sources');
      expect(listSources.title).toBe('List sources');
      expect(listSources.inputSchema).toMatchObject({
        type: 'object',
        additionalProperties: false,
        properties: {},
      });
      const listSourcesOutput = listSources.outputSchema as {
        type?: string;
        properties?: Record<string, unknown>;
      };
      expect(listSourcesOutput.type).toBe('object');
      expect(Object.keys(listSourcesOutput.properties ?? {})).toEqual(
        expect.arrayContaining(['built_at', 'sources']),
      );

      const size = new TextEncoder().encode(JSON.stringify(list)).length;
      expect(size).toBeLessThan(60 * 1024);
    } finally {
      await client.close();
    }
  });

  it('keeps the real tools/list answer below 60 KB', async () => {
    const {app, writeToken} = makeApp(new FakeCrumb());
    const client = await connect(app, writeToken);
    try {
      const list = await client.listTools();
      const size = new TextEncoder().encode(JSON.stringify(list)).length;
      expect(size).toBeLessThan(60 * 1024);
    } finally {
      await client.close();
    }
  });
});

describe('tool calls', () => {
  it('calls each of the 18 tools once with structuredContent and JSON text', async () => {
    const fake = new FakeCrumb();
    const {app, writeToken} = makeApp(fake);
    const client = await connect(app, writeToken);
    try {
      for (const call of TOOL_CALLS) {
        const result = await client.callTool({
          name: call.name,
          arguments: call.input,
        });
        const expected = DEFAULT_OUTPUTS[call.method];
        expect(result.isError ?? false).toBe(false);
        expect(result.structuredContent).toEqual(expected);
        expect(textOf(result)).toBe(JSON.stringify(expected));
      }

      expect(fake.inputs.get('getLog')).toMatchObject({
        from: '2026-12-27',
        view: 'entries',
        include_deleted: false,
        limit: 100,
      });
    } finally {
      await client.close();
    }
  });

  it('uses each MCP Crumb method from exactly one tool', async () => {
    const fake = new FakeCrumb();
    const {app, writeToken} = makeApp(fake);
    const client = await connect(app, writeToken);
    try {
      const names: string[] = [];
      for (const call of TOOL_CALLS) {
        const before = fake.calls.length;
        const result = await client.callTool({
          name: call.name,
          arguments: call.input,
        });
        expect(result.isError ?? false).toBe(false);
        expect(fake.calls).toHaveLength(before + 1);
        names.push(fake.calls[before] ?? '');
      }

      expect(names).toEqual(TOOL_CALLS.map(call => call.method));
      const mcpMethods = new Set(TOOL_CALLS.map(call => call.method));
      for (const method of mcpMethods) {
        expect(fake.calls.filter(item => item === method)).toHaveLength(1);
      }
      for (const method of REST_ONLY_METHODS) {
        expect(mcpMethods.has(method)).toBe(false);
      }
      expect(mcpMethods.size + REST_ONLY_METHODS.length).toBe(
        Object.keys(DEFAULT_OUTPUTS).length,
      );
      expect(fake.calls).toHaveLength(TOOL_NAMES.length);
    } finally {
      await client.close();
    }
  });
});

describe('list_sources', () => {
  it('returns the build time and source metadata', async () => {
    const fake = new FakeCrumb();
    const output = {
      built_at: '2026-12-27T08:00:00.000Z',
      sources: [
        {
          prefix: 'demo',
          type: 'food_file' as const,
          name: 'Invented Food File',
          version: '1.0',
          license: 'CC0 1.0',
          attribution: null,
          url: null,
          sha256: 'a'.repeat(64),
          food_count: 3,
        },
      ],
    };
    fake.override('listSources', () => output);
    const {app, readToken} = makeApp(fake);
    const client = await connect(app, readToken);
    try {
      const result = await client.callTool({name: 'list_sources'});
      expect(result.isError ?? false).toBe(false);
      expect(result.structuredContent).toEqual(output);
      expect(textOf(result)).toBe(JSON.stringify(output));
      expect(fake.calls).toEqual(['listSources']);
      expect(fake.inputs.get('listSources')).toEqual({});
    } finally {
      await client.close();
    }
  });

  it('rejects an unknown input field', async () => {
    const fake = new FakeCrumb();
    const {app, readToken} = makeApp(fake);
    const client = await connect(app, readToken);
    try {
      const result = await client.callTool({
        name: 'list_sources',
        arguments: {bogus: true},
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toMatch(/unrecognized key/i);
      expect(fake.calls).toEqual([]);
    } finally {
      await client.close();
    }
  });
});

describe('errors', () => {
  it('returns a CrumbError code, message and details as a tool error', async () => {
    const fake = new FakeCrumb();
    fake.override('saveRecipe', () => {
      throw new CrumbError(
        'version_conflict',
        'Recipe recipe:testrecipe1 is at version 2; you sent 1. Read it again.',
        {version: 2},
      );
    });
    const {app, writeToken} = makeApp(fake);
    const client = await connect(app, writeToken);
    try {
      const result = await client.callTool({
        name: 'save_recipe',
        arguments: TOOL_CALLS.find(call => call.name === 'save_recipe')?.input,
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe(
        'version_conflict: Recipe recipe:testrecipe1 is at version 2; you sent 1. Read it again.\n{"version":2}',
      );
    } finally {
      await client.close();
    }
  });

  it('omits details when a CrumbError has none', async () => {
    const fake = new FakeCrumb();
    fake.override('deleteItem', () => {
      throw new CrumbError(
        'not_found',
        'Log entry entry:missing was not found. Check the ID and try again.',
      );
    });
    const {app, writeToken} = makeApp(fake);
    const client = await connect(app, writeToken);
    try {
      const result = await client.callTool({
        name: 'delete_item',
        arguments: {id: 'entry:missing'},
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe(
        'not_found: Log entry entry:missing was not found. Check the ID and try again.',
      );
    } finally {
      await client.close();
    }
  });

  it('logs an unexpected error without the input and returns a general text', async () => {
    const fake = new FakeCrumb();
    fake.override('searchFood', () => {
      throw new Error('database exploded');
    });
    const {app, writeToken} = makeApp(fake);
    const client = await connect(app, writeToken);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await client.callTool({
        name: 'search_food',
        arguments: {query: 'private food words'},
      });
      expect(result.isError).toBe(true);
      const text = textOf(result);
      expect(text).not.toContain('database exploded');
      expect(text).not.toContain('private food words');
      expect(spy).toHaveBeenCalledTimes(1);
      const logged = spy.mock.calls
        .flat()
        .map(value => String(value))
        .join(' ');
      expect(logged).toContain('database exploded');
      expect(logged).not.toContain('private food words');
    } finally {
      spy.mockRestore();
      await client.close();
    }
  });

  it('rejects unknown top-level and nested input fields', async () => {
    const fake = new FakeCrumb();
    const {app, writeToken} = makeApp(fake);
    const client = await connect(app, writeToken);
    try {
      const top = await client.callTool({
        name: 'search_food',
        arguments: {query: 'dal', bogus: 1},
      });
      expect(top.isError).toBe(true);
      expect(textOf(top)).toMatch(/unrecognized key/i);
      expect(textOf(top)).toContain('bogus');

      const nested = await client.callTool({
        name: 'log_food',
        arguments: {
          items: [{words: 'dal', bogus: 1}],
          food_day: '2026-12-27',
          meal: 'lunch',
        },
      });
      expect(nested.isError).toBe(true);
      expect(textOf(nested)).toMatch(/unrecognized key/i);
      expect(textOf(nested)).toContain('bogus');

      const refined = await client.callTool({
        name: 'get_item',
        arguments: {id: 'own:testfood01', list: 'own'},
      });
      expect(refined.isError).toBe(true);
      expect(textOf(refined)).toContain('Give id or list, not both.');
      expect(fake.calls).toHaveLength(0);
    } finally {
      await client.close();
    }
  });
});

describe('read tokens', () => {
  it('still lists all tools but blocks write tools with a clear message', async () => {
    const fake = new FakeCrumb();
    const {app, readToken} = makeApp(fake);
    const client = await connect(app, readToken);
    try {
      const list = await client.listTools();
      expect(list.tools.map(tool => tool.name)).toEqual([...TOOL_NAMES]);

      for (const call of TOOL_CALLS) {
        if (EXPECTED_HINTS[call.name]?.['readOnlyHint'] === true) continue;
        const result = await client.callTool({
          name: call.name,
          arguments: call.input,
        });
        expect(result.isError).toBe(true);
        expect(textOf(result)).toMatch(/must have a write token/i);
      }
      expect(fake.calls).toHaveLength(0);

      const read = await client.callTool({
        name: 'search_food',
        arguments: {query: 'dal'},
      });
      expect(read.isError ?? false).toBe(false);
      const sources = await client.callTool({
        name: 'list_sources',
        arguments: {},
      });
      expect(sources.isError ?? false).toBe(false);
      expect(sources.structuredContent).toEqual(DEFAULT_OUTPUTS.listSources);
      expect(fake.calls).toEqual(['searchFood', 'listSources']);
    } finally {
      await client.close();
    }
  });
});

describe('missing values and deleted items', () => {
  it('keeps null nutrients as not known rather than zero', async () => {
    const fake = new FakeCrumb();
    fake.override('logFood', () => ({
      logged: true,
      entries: [
        logEntry({
          nutrients: nutrients({kcal: null, protein_g: null}),
        }),
      ],
      unsure: [],
      assumed: ['eaten_at', 'meal'],
      item_assumed: [{index: 0, assumed: ['eaten_at', 'meal']}],
      days: [daySummary()],
      notes: [],
      day: daySummary(),
    }));
    const {app, writeToken} = makeApp(fake);
    const client = await connect(app, writeToken);
    try {
      const result = await client.callTool({
        name: 'log_food',
        arguments: {
          items: [{words: 'dal', nutrients: {kcal: null, protein_g: null}}],
          food_day: '2026-12-27',
          meal: 'lunch',
        },
      });
      expect(result.isError ?? false).toBe(false);
      const sent = fake.inputs.get('logFood') as {
        items: Array<{nutrients?: {kcal?: number | null}}>;
      };
      expect(sent.items[0]?.nutrients?.kcal).toBeNull();
      const output = result.structuredContent as {
        entries: Array<{nutrients: {kcal: number | null}}>;
      };
      expect(output.entries[0]?.nutrients.kcal).toBeNull();
      expect(output.entries[0]?.nutrients.kcal).not.toBe(0);
    } finally {
      await client.close();
    }
  });

  it('returns deleted items when asked and flips the deleted flag', async () => {
    const fake = new FakeCrumb();
    fake.override('getItem', () => ({
      own_foods: [ownFood({deleted: true})],
      total: 1,
    }));
    const {app, writeToken} = makeApp(fake);
    const client = await connect(app, writeToken);
    try {
      const item = await client.callTool({
        name: 'get_item',
        arguments: {id: 'own:testfood01', include_deleted: true},
      });
      expect(item.isError ?? false).toBe(false);
      expect(fake.inputs.get('getItem')).toMatchObject({
        id: 'own:testfood01',
        include_deleted: true,
      });
      const output = item.structuredContent as {
        own_foods: Array<{deleted: boolean}>;
      };
      expect(output.own_foods[0]?.deleted).toBe(true);

      const deleted = await client.callTool({
        name: 'delete_item',
        arguments: {id: 'entry:testentry1'},
      });
      expect((deleted.structuredContent as {deleted: boolean}).deleted).toBe(
        true,
      );

      const restored = await client.callTool({
        name: 'restore_item',
        arguments: {id: 'entry:testentry1'},
      });
      expect((restored.structuredContent as {deleted: boolean}).deleted).toBe(
        false,
      );
    } finally {
      await client.close();
    }
  });
});

describe('repeat keys and versions in MCP', () => {
  it('passes version and repeat_key to Crumb', async () => {
    const fake = new FakeCrumb();
    const {app, writeToken} = makeApp(fake);
    const client = await connect(app, writeToken);
    const input = {id: 'entry:testentry1', version: 1, repeat_key: 'key-1'};
    try {
      await client.callTool({name: 'delete_item', arguments: input});
      await client.callTool({name: 'restore_item', arguments: input});
      expect(fake.inputs.get('deleteItem')).toEqual(input);
      expect(fake.inputs.get('restoreItem')).toEqual(input);
    } finally {
      await client.close();
    }
  });

  it('refuses repeat_key for save_menu_item', async () => {
    const fake = new FakeCrumb();
    const {app, writeToken} = makeApp(fake);
    const client = await connect(app, writeToken);
    try {
      const result = await client.callTool({
        name: 'save_menu_item',
        arguments: {
          restaurant: {name: 'Test Restaurant'},
          name: 'Test Item',
          sizes: [{label: 'Regular', nutrients: {kcal: 300}}],
          repeat_key: 'key-1',
        },
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toMatch(/unrecognized key/i);
      expect(fake.calls).toEqual([]);
    } finally {
      await client.close();
    }
  });
});
