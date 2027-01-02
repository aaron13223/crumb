import {afterEach, describe, expect, it} from 'vitest';
import {
  FixedClock,
  foodItem,
  memoryMain,
  nutrients,
} from '../../tests/fixtures/core.ts';
import {SqliteTokenService} from '../auth/token_service.ts';
import type {Crumb} from '../core/contracts/crumb.ts';
import {
  CrumbError,
  ERROR_STATUS,
  type ErrorCode,
} from '../core/contracts/errors.ts';
import {createApp} from '../server/app.ts';
import {loadConfig} from '../server/config.ts';
import {SharpImageFiles} from '../images/image_files.ts';
import {mountImageRoutes} from './image_routes.ts';
import {mountApi} from './routes.ts';

type InputOf<K extends keyof Crumb> = Parameters<Crumb[K]>[0];

interface CallRecord {
  readonly method: keyof Crumb;
  readonly input: unknown;
}

interface ErrorResponseBody {
  error: {code: string; message: string; details: unknown};
}

interface SchemaLike {
  $ref?: string;
  additionalProperties?: unknown;
}

interface MediaLike {
  schema?: SchemaLike;
}

interface ResponseLike {
  description?: string;
  content?: Record<string, MediaLike>;
}

interface OperationLike {
  summary?: string;
  requestBody?: {content?: Record<string, MediaLike>};
  responses?: Record<string, ResponseLike>;
}

interface OpenApiDocLike {
  openapi: string;
  info: {title: string; version: string};
  paths: Record<string, Record<string, OperationLike | undefined>>;
  components: {schemas: Record<string, SchemaLike>};
}

const NOW = '2026-12-27T07:35:00.000Z';
const FOOD = foodItem();

const OWN_FOOD = {
  ...FOOD,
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
} satisfies ReturnType<Crumb['saveFood']>;

const IMAGE = {
  id: 'image:testimage01',
  width: 10,
  height: 20,
  bytes: 30,
  caption: 'Test image',
  deleted: false,
  created_at: NOW,
  updated_at: NOW,
} satisfies ReturnType<Crumb['getImage']>;

const LOG_ENTRY = {
  id: 'entry:testentry01',
  food_day: '2026-12-27',
  eaten_at: '2026-12-27T13:05:00+05:30',
  meal: 'lunch',
  name: 'Test Food',
  amount: 1,
  unit: 'serving',
  grams: 100,
  nutrients: nutrients({kcal: 100, protein_g: 10, carbs_g: 10, fat_g: 2}),
  food_key: 'own:testfood01',
  source: 'own',
  exact_words: 'test food',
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
} satisfies ReturnType<Crumb['getLog']>['entries'][number];

const WATER_ENTRY = {
  id: 'water:testwater01',
  food_day: '2026-12-27',
  eaten_at: '2026-12-27T13:05:00+05:30',
  ml: 250,
  exact_words: null,
  made_by: null,
  time_assumed: false,
  version: 1,
  deleted: false,
  created_at: NOW,
  updated_at: NOW,
} satisfies ReturnType<Crumb['getLog']>['water'][number];

const GOAL = {
  metric: 'kcal',
  kind: 'target',
  amount: 2000,
  start_date: '2026-12-27',
} satisfies ReturnType<Crumb['setGoal']>['goals'][number];

const DAY_SUMMARY = {
  food_day: '2026-12-27',
  entry_count: 1,
  total: {nutrients: nutrients({kcal: 100}), missing: []},
  water_ml: null,
  goals: [GOAL],
  status: null,
  status_version: 0,
} satisfies NonNullable<ReturnType<Crumb['logFood']>['day']>;

const LOG_DAY = {
  ...DAY_SUMMARY,
  meals: [],
} satisfies ReturnType<Crumb['getLog']>['days'][number];

const USER_SETTINGS = {
  meal_times: [
    {time: '05:00', meal: 'breakfast'},
    {time: '11:00', meal: 'lunch'},
    {time: '16:00', meal: 'snack'},
    {time: '19:00', meal: 'dinner'},
    {time: '00:00', meal: 'snack'},
  ],
  day_start: '00:00',
  time_zone: 'Asia/Kolkata',
  glass_ml: 250,
  bottle_ml: 750,
} satisfies ReturnType<Crumb['getSettings']>;

const INGREDIENT = {
  id: 'line:testline01',
  food_key: 'own:testfood01',
  name: 'Test Food',
  amount: 100,
  unit: 'g',
  grams: 100,
  state: null,
  note: null,
  group: null,
  nutrients: nutrients({kcal: 100}),
  estimate: false,
} satisfies ReturnType<Crumb['saveRecipe']>['recipe']['ingredients'][number];

const RECIPE = {
  id: 'recipe:testrecipe01',
  version: 1,
  name: 'Test Recipe',
  aliases: [],
  ingredients: [INGREDIENT],
  steps: ['Mix'],
  prep_min: null,
  cook_min: null,
  total_min: null,
  servings: 2,
  cooked_grams: null,
  tags: [],
  notes: null,
  source_url: null,
  links: [],
  import_key: null,
  total: {nutrients: nutrients({kcal: 100}), missing: []},
  per_serving: nutrients({kcal: 50}),
  per_100g: null,
  images: [],
  times_logged: 0,
  last_logged: null,
  deleted: false,
  created_at: NOW,
  updated_at: NOW,
} satisfies ReturnType<Crumb['saveRecipe']>['recipe'];

const SAVED_MEAL = {
  id: 'meal:testmeal01',
  version: 1,
  name: 'Test Meal',
  aliases: [],
  items: [INGREDIENT],
  notes: null,
  total: {nutrients: nutrients({kcal: 100}), missing: []},
  images: [],
  times_logged: 0,
  last_logged: null,
  deleted: false,
  created_at: NOW,
  updated_at: NOW,
} satisfies ReturnType<Crumb['saveMeal']>;

const MENU_ITEM = {
  id: 'menu:cafe/latte',
  restaurant: 'Cafe',
  name: 'Latte',
  aliases: [],
  category: null,
  allergens: null,
  active: true,
  sizes: [
    {
      food: foodItem({
        food_key: 'menu:cafe/latte/regular',
        kind: 'menu',
        name: 'Latte',
        basis: 'per_serving',
        serving_grams: 250,
      }),
      label: 'Regular',
      is_default: true,
      ml: 250,
      price_inr: null,
      source_kind: 'estimate',
      source_url: null,
      checked_on: '2026-12-27',
    },
  ],
} satisfies ReturnType<Crumb['saveMenuItem']>;

const SEARCH_OUTPUT = {
  query: 'test',
  sure: true,
  not_sure_because: [],
  candidates: [
    {
      food: FOOD,
      match: 'exact',
      portion: {grams: 100, servings: null, known: true, assumed: null},
      nutrients: nutrients({kcal: 100}),
      warnings: [],
    },
  ],
  past_foods: [],
} satisfies ReturnType<Crumb['searchFood']>;

const GET_ITEM_OUTPUT = {
  own_foods: [OWN_FOOD],
  total: 1,
} satisfies ReturnType<Crumb['getItem']>;

const LOG_FOOD_OUTPUT = {
  logged: true,
  entries: [LOG_ENTRY],
  unsure: [],
  assumed: [],
  item_assumed: [{index: 0, assumed: []}],
  days: [DAY_SUMMARY],
  notes: [],
  day: DAY_SUMMARY,
} satisfies ReturnType<Crumb['logFood']>;

const LOG_WATER_OUTPUT = {
  entry: WATER_ENTRY,
  assumed: [],
  notes: [],
  day: DAY_SUMMARY,
} satisfies ReturnType<Crumb['logWater']>;

const UPDATE_ENTRY_OUTPUT = {
  entry: LOG_ENTRY,
  water: null,
  notes: [],
  days: [DAY_SUMMARY],
} satisfies ReturnType<Crumb['updateEntry']>;

const IMPORT_LOG_OUTPUT = {
  written: true,
  dry_run: false,
  added: 1,
  already_there: 0,
  problems: 0,
  results: [
    {
      index: 0,
      client_id: 'import-1',
      status: 'added',
      row_ids: ['entry:testentry01'],
      error: null,
      not_sure_because: [],
      candidates: [],
      notes: [],
    },
  ],
  food_days: ['2026-12-27'],
} satisfies ReturnType<Crumb['importLog']>;

const COPY_ENTRIES_OUTPUT = {
  entries: [LOG_ENTRY],
  water: [],
  notes: [],
  day: DAY_SUMMARY,
} satisfies ReturnType<Crumb['copyEntries']>;

const GET_LOG_OUTPUT = {
  from: '2026-12-27',
  to: '2026-12-27',
  entries: [LOG_ENTRY],
  water: [WATER_ENTRY],
  days: [LOG_DAY],
  averages: [],
  next_cursor: null,
} satisfies ReturnType<Crumb['getLog']>;

const SAVE_RECIPE_OUTPUT = {
  recipe: RECIPE,
  already_there: false,
  changes: [],
  not_refreshed: [],
} satisfies ReturnType<Crumb['saveRecipe']>;

const SET_GOAL_OUTPUT = {
  goals: [GOAL],
  history: [GOAL],
} satisfies ReturnType<Crumb['setGoal']>;

const METRICS_OUTPUT = {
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
} satisfies ReturnType<Crumb['getMetrics']>;

const REMOVE_OUTPUT = {
  id: 'own:testfood01',
  deleted: true,
  changed: true,
  name: 'Test Food',
  version: 2,
  day: null,
} satisfies ReturnType<Crumb['deleteItem']>;

const RESTORE_OUTPUT = {
  ...REMOVE_OUTPUT,
  deleted: false,
} satisfies ReturnType<Crumb['restoreItem']>;

const LIST_SOURCES_OUTPUT = {
  built_at: NOW,
  sources: [
    {
      prefix: 'demo',
      type: 'food_file',
      name: 'Invented Food File',
      version: '1.0',
      license: 'CC0 1.0',
      attribution: null,
      url: null,
      sha256: 'a'.repeat(64),
      food_count: 3,
    },
  ],
} satisfies ReturnType<Crumb['listSources']>;

class FakeCrumb implements Crumb {
  readonly calls: CallRecord[] = [];
  error: CrumbError | null = null;
  getItemResult: ReturnType<Crumb['getItem']> = GET_ITEM_OUTPUT;
  logFoodResult: ReturnType<Crumb['logFood']> = LOG_FOOD_OUTPUT;
  importLogResult: ReturnType<Crumb['importLog']> = IMPORT_LOG_OUTPUT;
  removeResult: ReturnType<Crumb['deleteItem']> = REMOVE_OUTPUT;
  restoreResult: ReturnType<Crumb['restoreItem']> = RESTORE_OUTPUT;
  listSourcesResult: ReturnType<Crumb['listSources']> = LIST_SOURCES_OUTPUT;
  settingsResult: ReturnType<Crumb['getSettings']> = USER_SETTINGS;

  private record(method: keyof Crumb, input: unknown): void {
    this.calls.push({method, input});
    if (this.error !== null) throw this.error;
  }

  searchFood(input: InputOf<'searchFood'>): ReturnType<Crumb['searchFood']> {
    this.record('searchFood', input);
    return SEARCH_OUTPUT;
  }

  getItem(input: InputOf<'getItem'>): ReturnType<Crumb['getItem']> {
    this.record('getItem', input);
    return this.getItemResult;
  }

  logFood(input: InputOf<'logFood'>): ReturnType<Crumb['logFood']> {
    this.record('logFood', input);
    return this.logFoodResult;
  }

  logWater(input: InputOf<'logWater'>): ReturnType<Crumb['logWater']> {
    this.record('logWater', input);
    return LOG_WATER_OUTPUT;
  }

  importLog(input: InputOf<'importLog'>): ReturnType<Crumb['importLog']> {
    this.record('importLog', input);
    return this.importLogResult;
  }

  updateEntry(input: InputOf<'updateEntry'>): ReturnType<Crumb['updateEntry']> {
    this.record('updateEntry', input);
    return UPDATE_ENTRY_OUTPUT;
  }

  copyEntries(input: InputOf<'copyEntries'>): ReturnType<Crumb['copyEntries']> {
    this.record('copyEntries', input);
    return COPY_ENTRIES_OUTPUT;
  }

  getLog(input: InputOf<'getLog'>): ReturnType<Crumb['getLog']> {
    this.record('getLog', input);
    return GET_LOG_OUTPUT;
  }

  saveFood(input: InputOf<'saveFood'>): ReturnType<Crumb['saveFood']> {
    this.record('saveFood', input);
    return OWN_FOOD;
  }

  saveRecipe(input: InputOf<'saveRecipe'>): ReturnType<Crumb['saveRecipe']> {
    this.record('saveRecipe', input);
    return SAVE_RECIPE_OUTPUT;
  }

  saveMeal(input: InputOf<'saveMeal'>): ReturnType<Crumb['saveMeal']> {
    this.record('saveMeal', input);
    return SAVED_MEAL;
  }

  saveMenuItem(
    input: InputOf<'saveMenuItem'>,
  ): ReturnType<Crumb['saveMenuItem']> {
    this.record('saveMenuItem', input);
    return MENU_ITEM;
  }

  setGoal(input: InputOf<'setGoal'>): ReturnType<Crumb['setGoal']> {
    this.record('setGoal', input);
    return SET_GOAL_OUTPUT;
  }

  getGoals(): ReturnType<Crumb['getGoals']> {
    this.record('getGoals', undefined);
    return SET_GOAL_OUTPUT;
  }

  setDay(input: InputOf<'setDay'>): ReturnType<Crumb['setDay']> {
    this.record('setDay', input);
    return {
      food_day: '2026-12-26',
      status: 'fast',
      version: 1,
      entry_count: 0,
    };
  }

  getMetrics(input: InputOf<'getMetrics'>): ReturnType<Crumb['getMetrics']> {
    this.record('getMetrics', input);
    return METRICS_OUTPUT;
  }

  getSettings(): ReturnType<Crumb['getSettings']> {
    this.record('getSettings', undefined);
    return this.settingsResult;
  }

  saveSettings(
    input: InputOf<'saveSettings'>,
  ): ReturnType<Crumb['saveSettings']> {
    this.record('saveSettings', input);
    return this.settingsResult;
  }

  deleteItem(input: InputOf<'deleteItem'>): ReturnType<Crumb['deleteItem']> {
    this.record('deleteItem', input);
    return this.removeResult;
  }

  listSources(): ReturnType<Crumb['listSources']> {
    this.record('listSources', undefined);
    return this.listSourcesResult;
  }

  restoreItem(input: InputOf<'restoreItem'>): ReturnType<Crumb['restoreItem']> {
    this.record('restoreItem', input);
    return this.restoreResult;
  }

  addImage(input: InputOf<'addImage'>): ReturnType<Crumb['addImage']> {
    this.record('addImage', input);
    return IMAGE;
  }

  repeatImage(input: InputOf<'repeatImage'>): ReturnType<Crumb['repeatImage']> {
    this.record('repeatImage', input);
    return null;
  }

  getImage(id: string): ReturnType<Crumb['getImage']> {
    this.record('getImage', id);
    return IMAGE;
  }

  updateImage(input: InputOf<'updateImage'>): ReturnType<Crumb['updateImage']> {
    this.record('updateImage', input);
    return IMAGE;
  }

  expiredImages(now: Date): ReturnType<Crumb['expiredImages']> {
    this.record('expiredImages', now);
    return [];
  }

  purgeImages(ids: readonly string[]): ReturnType<Crumb['purgeImages']> {
    this.record('purgeImages', ids);
  }

  imageIds(): ReturnType<Crumb['imageIds']> {
    this.record('imageIds', undefined);
    return [];
  }
}

const dbs: Array<ReturnType<typeof memoryMain>> = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});

function makeApp(crumb: Crumb, scope: 'read' | 'write' = 'write') {
  const db = memoryMain();
  dbs.push(db);
  const tokens = new SqliteTokenService(db, new FixedClock());
  const config = loadConfig({CRUMB_ALLOWED_HOSTS: 'crumb.local'});
  const app = createApp({
    config,
    tokens,
    health: () => ({ok: true}),
    mount: mounted => {
      mountApi(mounted, crumb);
      mountImageRoutes(mounted, {
        crumb,
        files: new SharpImageFiles('unused'),
      });
    },
  });
  const issued = tokens.issue('test client', scope);
  return {app, token: issued.token};
}

interface RequestSpec {
  readonly method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  readonly body?: unknown;
  readonly rawBody?: string;
  readonly headers?: Record<string, string>;
}

async function call(
  app: ReturnType<typeof createApp>,
  token: string,
  path: string,
  spec: RequestSpec = {},
): Promise<Response> {
  const headers = new Headers();
  headers.set('Host', 'localhost');
  headers.set('Authorization', `Bearer ${token}`);
  for (const [name, value] of Object.entries(spec.headers ?? {})) {
    headers.set(name, value);
  }
  let body: string | undefined;
  if (spec.rawBody !== undefined) body = spec.rawBody;
  else if (spec.body !== undefined) body = JSON.stringify(spec.body);
  if (body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const init: RequestInit = {headers};
  if (spec.method !== undefined) init.method = spec.method;
  if (body !== undefined) init.body = body;
  return app.request(path, init);
}

async function responseJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

interface RouteCase {
  readonly name: string;
  readonly requestPath: string;
  readonly openApiPath: string;
  readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  readonly write: boolean;
  readonly body?: unknown;
  readonly rawBody?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly status?: number;
  readonly crumbMethod: keyof Crumb | null;
  readonly expectedInput: unknown;
}

const ROUTE_TABLE: readonly RouteCase[] = [
  {
    name: 'GET /api/foods/search',
    requestPath:
      '/api/foods/search?query=dal&amount=1&unit=katori&kinds=catalog,own&limit=3',
    openApiPath: '/api/foods/search',
    method: 'GET',
    write: false,
    crumbMethod: 'searchFood',
    expectedInput: {
      query: 'dal',
      amount: 1,
      unit: 'katori',
      kinds: ['catalog', 'own'],
      limit: 3,
    },
  },
  {
    name: 'GET /api/items/{id}',
    requestPath:
      '/api/items/menu%3Acafe%2Flatte?include_deleted=true&limit=10&offset=2',
    openApiPath: '/api/items/{id}',
    method: 'GET',
    write: false,
    crumbMethod: 'getItem',
    expectedInput: {
      include_deleted: true,
      limit: 10,
      offset: 2,
      id: 'menu:cafe/latte',
    },
  },
  {
    name: 'GET /api/items?list=own',
    requestPath:
      '/api/items?list=own&text=test&include_deleted=false&limit=10&offset=2',
    openApiPath: '/api/items',
    method: 'GET',
    write: false,
    crumbMethod: 'getItem',
    expectedInput: {
      list: 'own',
      text: 'test',
      include_deleted: false,
      limit: 10,
      offset: 2,
    },
  },
  {
    name: 'POST /api/images',
    requestPath: '/api/images',
    openApiPath: '/api/images',
    method: 'POST',
    write: true,
    rawBody: 'image bytes',
    headers: {'content-type': 'image/png'},
    status: 400,
    crumbMethod: null,
    expectedInput: null,
  },
  {
    name: 'GET /api/images/{id}',
    requestPath: '/api/images/image%3Atestimage01?size=preview',
    openApiPath: '/api/images/{id}',
    method: 'GET',
    write: false,
    status: 404,
    crumbMethod: 'getImage',
    expectedInput: 'image:testimage01',
  },
  {
    name: 'PATCH /api/images/{id}',
    requestPath: '/api/images/image%3Atestimage01',
    openApiPath: '/api/images/{id}',
    method: 'PATCH',
    write: true,
    body: {caption: 'New caption'},
    crumbMethod: 'updateImage',
    expectedInput: {caption: 'New caption', id: 'image:testimage01'},
  },
  {
    name: 'DELETE /api/images/{id}',
    requestPath: '/api/images/image%3Atestimage01',
    openApiPath: '/api/images/{id}',
    method: 'DELETE',
    write: true,
    crumbMethod: 'deleteItem',
    expectedInput: {id: 'image:testimage01'},
  },
  {
    name: 'POST /api/images/{id}/restore',
    requestPath: '/api/images/image%3Atestimage01/restore',
    openApiPath: '/api/images/{id}/restore',
    method: 'POST',
    write: true,
    crumbMethod: 'restoreItem',
    expectedInput: {id: 'image:testimage01'},
  },
  {
    name: 'POST /api/log/food',
    requestPath: '/api/log/food',
    openApiPath: '/api/log/food',
    method: 'POST',
    write: true,
    body: {
      items: [{words: 'test food', amount: 1, unit: 'serving'}],
      meal: 'lunch',
    },
    crumbMethod: 'logFood',
    expectedInput: {
      items: [{words: 'test food', amount: 1, unit: 'serving'}],
      meal: 'lunch',
    },
  },
  {
    name: 'POST /api/log/water',
    requestPath: '/api/log/water',
    openApiPath: '/api/log/water',
    method: 'POST',
    write: true,
    body: {amount: 1, unit: 'glass', food_day: '2026-12-27'},
    crumbMethod: 'logWater',
    expectedInput: {amount: 1, unit: 'glass', food_day: '2026-12-27'},
  },
  {
    name: 'POST /api/log/import',
    requestPath: '/api/log/import',
    openApiPath: '/api/log/import',
    method: 'POST',
    write: true,
    body: {
      entries: [
        {
          client_id: 'import-1',
          food_key: 'own:testfood01',
          amount: 1,
          unit: 'serving',
          food_day: '2026-12-27',
          meal: 'lunch',
        },
      ],
    },
    crumbMethod: 'importLog',
    expectedInput: {
      entries: [
        {
          client_id: 'import-1',
          food_key: 'own:testfood01',
          amount: 1,
          unit: 'serving',
          food_day: '2026-12-27',
          meal: 'lunch',
        },
      ],
      dry_run: false,
      learn: false,
    },
  },
  {
    name: 'PATCH /api/log/{id}',
    requestPath: '/api/log/entry%3Atestentry01',
    openApiPath: '/api/log/{id}',
    method: 'PATCH',
    write: true,
    body: {
      name: 'Test Food',
      eaten_at: null,
      grams: null,
      exact_words: null,
    },
    crumbMethod: 'updateEntry',
    expectedInput: {
      name: 'Test Food',
      eaten_at: null,
      grams: null,
      exact_words: null,
      id: 'entry:testentry01',
    },
  },
  {
    name: 'POST /api/log/copy',
    requestPath: '/api/log/copy',
    openApiPath: '/api/log/copy',
    method: 'POST',
    write: true,
    body: {
      entry_id: 'entry:testentry01',
      to_day: '2026-12-28',
      include_water: true,
    },
    crumbMethod: 'copyEntries',
    expectedInput: {
      entry_id: 'entry:testentry01',
      to_day: '2026-12-28',
      include_water: true,
    },
  },
  {
    name: 'GET /api/log',
    requestPath:
      '/api/log?from=2026-12-27&to=2026-12-27&view=day&include_deleted=false&limit=10',
    openApiPath: '/api/log',
    method: 'GET',
    write: false,
    crumbMethod: 'getLog',
    expectedInput: {
      from: '2026-12-27',
      to: '2026-12-27',
      view: 'day',
      include_deleted: false,
      limit: 10,
    },
  },
  {
    name: 'POST /api/foods',
    requestPath: '/api/foods',
    openApiPath: '/api/foods',
    method: 'POST',
    write: true,
    body: {
      name: 'New Food',
      brand: null,
      basis: 'per_100g',
      serving_grams: null,
      nutrients: {kcal: 100, protein_g: null},
      serving_weights: [{unit: 'piece', grams: 50}],
      source_url: null,
      source_note: null,
    },
    crumbMethod: 'saveFood',
    expectedInput: {
      name: 'New Food',
      brand: null,
      basis: 'per_100g',
      serving_grams: null,
      nutrients: {kcal: 100, protein_g: null},
      serving_weights: [{unit: 'piece', grams: 50}],
      source_url: null,
      source_note: null,
    },
  },
  {
    name: 'PATCH /api/foods/{id}',
    requestPath: '/api/foods/own%3Atestfood01',
    openApiPath: '/api/foods/{id}',
    method: 'PATCH',
    write: true,
    body: {name: 'Changed Food', brand: null},
    crumbMethod: 'saveFood',
    expectedInput: {name: 'Changed Food', brand: null, id: 'own:testfood01'},
  },
  {
    name: 'POST /api/recipes',
    requestPath: '/api/recipes',
    openApiPath: '/api/recipes',
    method: 'POST',
    write: true,
    body: {
      name: 'New Recipe',
      ingredients: [
        {
          food_key: 'own:testfood01',
          amount: 1,
          unit: 'serving',
          nutrients: {kcal: 100},
        },
      ],
      servings: 2,
    },
    crumbMethod: 'saveRecipe',
    expectedInput: {
      name: 'New Recipe',
      ingredients: [
        {
          food_key: 'own:testfood01',
          amount: 1,
          unit: 'serving',
          nutrients: {kcal: 100},
        },
      ],
      servings: 2,
    },
  },
  {
    name: 'PATCH /api/recipes/{id}',
    requestPath: '/api/recipes/recipe%3Atestrecipe01',
    openApiPath: '/api/recipes/{id}',
    method: 'PATCH',
    write: true,
    body: {version: 1, name: 'Changed Recipe'},
    crumbMethod: 'saveRecipe',
    expectedInput: {
      version: 1,
      name: 'Changed Recipe',
      id: 'recipe:testrecipe01',
    },
  },
  {
    name: 'POST /api/meals',
    requestPath: '/api/meals',
    openApiPath: '/api/meals',
    method: 'POST',
    write: true,
    body: {
      name: 'New Meal',
      items: [{food_key: 'own:testfood01', amount: 1, unit: 'serving'}],
    },
    crumbMethod: 'saveMeal',
    expectedInput: {
      name: 'New Meal',
      items: [{food_key: 'own:testfood01', amount: 1, unit: 'serving'}],
    },
  },
  {
    name: 'PATCH /api/meals/{id}',
    requestPath: '/api/meals/meal%3Atestmeal01',
    openApiPath: '/api/meals/{id}',
    method: 'PATCH',
    write: true,
    body: {version: 1, name: 'Changed Meal'},
    crumbMethod: 'saveMeal',
    expectedInput: {version: 1, name: 'Changed Meal', id: 'meal:testmeal01'},
  },
  {
    name: 'PUT /api/menu-items',
    requestPath: '/api/menu-items',
    openApiPath: '/api/menu-items',
    method: 'PUT',
    write: true,
    body: {
      restaurant: {name: 'Cafe', slug: 'cafe'},
      slug: 'latte',
      name: 'Latte',
      category: null,
      allergens: null,
      sizes: [
        {
          label: 'Regular',
          is_default: true,
          ml: 250,
          nutrients: {kcal: 100},
          source: {kind: 'estimate', checked_on: '2026-12-27'},
        },
      ],
    },
    crumbMethod: 'saveMenuItem',
    expectedInput: {
      restaurant: {name: 'Cafe', slug: 'cafe'},
      slug: 'latte',
      name: 'Latte',
      category: null,
      allergens: null,
      sizes: [
        {
          label: 'Regular',
          is_default: true,
          ml: 250,
          nutrients: {kcal: 100},
          source: {kind: 'estimate', checked_on: '2026-12-27'},
        },
      ],
    },
  },
  {
    name: 'PUT /api/goals',
    requestPath: '/api/goals',
    openApiPath: '/api/goals',
    method: 'PUT',
    write: true,
    body: {
      goals: [
        {
          metric: 'kcal',
          kind: 'target',
          amount: 2000,
          start_date: '2026-12-27',
        },
      ],
    },
    crumbMethod: 'setGoal',
    expectedInput: {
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
    name: 'GET /api/goals',
    requestPath: '/api/goals',
    openApiPath: '/api/goals',
    method: 'GET',
    write: false,
    crumbMethod: 'getGoals',
    expectedInput: undefined,
  },
  {
    name: 'PUT /api/days/{food_day}',
    requestPath: '/api/days/2026-12-26',
    openApiPath: '/api/days/{food_day}',
    method: 'PUT',
    write: true,
    body: {status: 'fast'},
    crumbMethod: 'setDay',
    expectedInput: {food_day: '2026-12-26', status: 'fast'},
  },
  {
    name: 'GET /api/metrics',
    requestPath:
      '/api/metrics?from=2026-12-20&to=2026-12-26&nutrients=kcal,iron_mg&group_by=week&limit=5',
    openApiPath: '/api/metrics',
    method: 'GET',
    write: false,
    crumbMethod: 'getMetrics',
    expectedInput: {
      from: '2026-12-20',
      to: '2026-12-26',
      nutrients: ['kcal', 'iron_mg'],
      group_by: 'week',
      limit: 5,
    },
  },
  {
    name: 'GET /api/settings',
    requestPath: '/api/settings',
    openApiPath: '/api/settings',
    method: 'GET',
    write: false,
    crumbMethod: 'getSettings',
    expectedInput: undefined,
  },
  {
    name: 'PUT /api/settings',
    requestPath: '/api/settings',
    openApiPath: '/api/settings',
    method: 'PUT',
    write: true,
    body: {day_start: '01:00'},
    crumbMethod: 'saveSettings',
    expectedInput: {day_start: '01:00'},
  },
  {
    name: 'DELETE /api/items/{id}',
    requestPath: '/api/items/own%3Atestfood01',
    openApiPath: '/api/items/{id}',
    method: 'DELETE',
    write: true,
    crumbMethod: 'deleteItem',
    expectedInput: {id: 'own:testfood01'},
  },
  {
    name: 'POST /api/items/{id}/restore',
    requestPath: '/api/items/menu%3Acafe%2Flatte/restore',
    openApiPath: '/api/items/{id}/restore',
    method: 'POST',
    write: true,
    crumbMethod: 'restoreItem',
    expectedInput: {id: 'menu:cafe/latte'},
  },
  {
    name: 'GET /api/sources',
    requestPath: '/api/sources',
    openApiPath: '/api/sources',
    method: 'GET',
    write: false,
    crumbMethod: 'listSources',
    expectedInput: undefined,
  },
  {
    name: 'GET /api/openapi.json',
    requestPath: '/api/openapi.json',
    openApiPath: '/api/openapi.json',
    method: 'GET',
    write: false,
    crumbMethod: null,
    expectedInput: null,
  },
];

describe('every route', () => {
  for (const route of ROUTE_TABLE) {
    it(`${route.name} answers with the route contract`, async () => {
      const fake = new FakeCrumb();
      const {app, token} = makeApp(fake);
      const res = await call(app, token, route.requestPath, {
        method: route.method,
        body: route.body,
        rawBody: route.rawBody,
        headers: route.headers,
      });
      expect(res.status).toBe(route.status ?? 200);
      if (route.crumbMethod === null) {
        expect(fake.calls).toEqual([]);
        if (route.status === undefined) {
          const doc = await responseJson<OpenApiDocLike>(res);
          expect(doc.openapi).toBe('3.0.0');
        } else {
          const error = await responseJson<ErrorResponseBody>(res);
          expect(error.error.code).toBe('invalid_input');
          expect(error.error.message).toContain('JPEG');
        }
        return;
      }
      expect(fake.calls).toEqual([
        {method: route.crumbMethod, input: route.expectedInput},
      ]);
    });
  }

  it('covers each Crumb method that has a route', () => {
    const allMethods: readonly (keyof Crumb)[] = [
      'searchFood',
      'getItem',
      'logFood',
      'logWater',
      'importLog',
      'updateEntry',
      'copyEntries',
      'getLog',
      'saveFood',
      'saveRecipe',
      'saveMeal',
      'saveMenuItem',
      'setGoal',
      'getGoals',
      'setDay',
      'getMetrics',
      'getSettings',
      'saveSettings',
      'deleteItem',
      'restoreItem',
      'listSources',
      'addImage',
      'repeatImage',
      'getImage',
      'updateImage',
      'expiredImages',
      'purgeImages',
      'imageIds',
    ];
    const noRoute: readonly (keyof Crumb)[] = [
      'addImage',
      'repeatImage',
      'expiredImages',
      'purgeImages',
      'imageIds',
    ];
    const expected = allMethods.filter(method => !noRoute.includes(method));
    const covered = new Set(
      ROUTE_TABLE.flatMap(route =>
        route.crumbMethod === null ? [] : [route.crumbMethod],
      ),
    );
    expect([...covered].sort()).toEqual([...expected].sort());
  });

  it('lets a read token call a read route', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake, 'read');
    const res = await call(app, token, '/api/foods/search?query=dal');
    expect(res.status).toBe(200);
    expect(fake.calls).toHaveLength(1);
  });
});

describe('write routes and read tokens', () => {
  const writeRoutes = ROUTE_TABLE.filter(route => route.write);

  it('covers all write routes', () => {
    expect(writeRoutes).toHaveLength(21);
  });

  for (const route of writeRoutes) {
    it(`${route.method} ${route.openApiPath} returns 403 before reading the body`, async () => {
      const fake = new FakeCrumb();
      const {app, token} = makeApp(fake, 'read');
      const res = await call(app, token, route.requestPath, {
        method: route.method,
        rawBody:
          route.rawBody ?? (route.body === undefined ? undefined : '{not json'),
        headers: route.headers,
      });
      expect(res.status).toBe(403);
      expect(fake.calls).toEqual([]);
      expect(await responseJson<ErrorResponseBody>(res)).toEqual({
        error: {
          code: 'forbidden',
          message: 'A token with write scope is required for this route.',
          details: {required_scope: 'write'},
        },
      });
    });
  }
});

describe('URL-encoded item IDs', () => {
  it('decodes a menu item ID with a slash in one path segment', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake);
    const getRes = await call(app, token, '/api/items/menu%3Acafe%2Flatte');
    expect(getRes.status).toBe(200);
    expect(fake.calls.at(-1)).toEqual({
      method: 'getItem',
      input: {
        include_deleted: false,
        limit: 25,
        offset: 0,
        id: 'menu:cafe/latte',
      },
    });

    const deleteRes = await call(app, token, '/api/items/menu%3Acafe%2Flatte', {
      method: 'DELETE',
    });
    expect(deleteRes.status).toBe(200);
    expect(fake.calls.at(-1)).toEqual({
      method: 'deleteItem',
      input: {id: 'menu:cafe/latte'},
    });

    const restoreRes = await call(
      app,
      token,
      '/api/items/menu%3Acafe%2Flatte/restore',
      {method: 'POST'},
    );
    expect(restoreRes.status).toBe(200);
    expect(fake.calls.at(-1)).toEqual({
      method: 'restoreItem',
      input: {id: 'menu:cafe/latte'},
    });
  });

  it('decodes a colon in an own food ID', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake);
    const res = await call(app, token, '/api/foods/own%3Atestfood01', {
      method: 'PATCH',
      body: {name: 'Changed'},
    });
    expect(res.status).toBe(200);
    expect(fake.calls.at(-1)).toEqual({
      method: 'saveFood',
      input: {name: 'Changed', id: 'own:testfood01'},
    });
  });
});

describe('query coercion', () => {
  it('turns query numbers into numbers and kinds into a comma list', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake, 'read');
    const res = await call(
      app,
      token,
      '/api/foods/search?query=dal&amount=2.5&kinds=catalog,own&limit=7',
    );
    expect(res.status).toBe(200);
    expect(fake.calls[0]?.input).toEqual({
      query: 'dal',
      amount: 2.5,
      kinds: ['catalog', 'own'],
      limit: 7,
    });
  });

  it('fills query defaults from the base schemas', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake, 'read');
    const search = await call(app, token, '/api/foods/search?query=dal');
    expect(search.status).toBe(200);
    expect(fake.calls[0]?.input).toEqual({query: 'dal', limit: 5});

    const items = await call(app, token, '/api/items?list=own');
    expect(items.status).toBe(200);
    expect(fake.calls[1]?.input).toEqual({
      list: 'own',
      include_deleted: false,
      limit: 25,
      offset: 0,
    });

    const log = await call(app, token, '/api/log?from=2026-12-27');
    expect(log.status).toBe(200);
    expect(fake.calls[2]?.input).toEqual({
      from: '2026-12-27',
      view: 'entries',
      include_deleted: false,
      limit: 100,
    });
  });

  it('parses the string "false" as false, not as truthy', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake, 'read');
    const res = await call(
      app,
      token,
      '/api/items?list=own&include_deleted=false',
    );
    expect(res.status).toBe(200);
    const input = fake.calls[0]?.input as {include_deleted?: unknown};
    expect(input.include_deleted).toBe(false);
  });

  const invalidQueries: ReadonlyArray<{path: string; field: string}> = [
    {path: '/api/foods/search', field: 'query'},
    {path: '/api/foods/search?query=dal&amount=abc', field: 'amount'},
    {path: '/api/foods/search?query=dal&kinds=bad', field: 'kinds'},
    {path: '/api/foods/search?query=dal&wrong=1', field: 'wrong'},
    {
      path: '/api/items?list=own&include_deleted=nope',
      field: 'include_deleted',
    },
    {path: '/api/items?list=own&limit=0', field: 'limit'},
    {path: '/api/log?from=not-a-date', field: 'from'},
  ];

  for (const query of invalidQueries) {
    it(`returns 400 and names ${query.field} for ${query.path}`, async () => {
      const fake = new FakeCrumb();
      const {app, token} = makeApp(fake, 'read');
      const res = await call(app, token, query.path);
      expect(res.status).toBe(400);
      const body = await responseJson<ErrorResponseBody>(res);
      expect(body.error.code).toBe('invalid_input');
      expect(body.error.message).toContain(query.field);
      expect(Array.isArray(body.error.details)).toBe(true);
      expect(fake.calls).toEqual([]);
    });
  }
});

describe('Crumb errors', () => {
  const errorCases = Object.entries(ERROR_STATUS) as ReadonlyArray<
    [ErrorCode, number]
  >;

  for (const [code, status] of errorCases) {
    it(`maps ${code} to HTTP ${status} and keeps the details`, async () => {
      const fake = new FakeCrumb();
      fake.error = new CrumbError(code, `How to fix ${code}.`, {code});
      const {app, token} = makeApp(fake, 'read');
      const res = await call(app, token, '/api/foods/search?query=dal');
      expect(res.status).toBe(status);
      expect(await responseJson<ErrorResponseBody>(res)).toEqual({
        error: {
          code,
          message: `How to fix ${code}.`,
          details: {code},
        },
      });
    });
  }

  it('returns 409 deleted when an update touches a deleted entry', async () => {
    const fake = new FakeCrumb();
    fake.error = new CrumbError(
      'deleted',
      'The entry is deleted. Restore it first.',
    );
    const {app, token} = makeApp(fake);
    const res = await call(app, token, '/api/log/entry%3Atestentry01', {
      method: 'PATCH',
      body: {name: 'Changed'},
    });
    expect(res.status).toBe(409);
    expect(await responseJson<ErrorResponseBody>(res)).toEqual({
      error: {
        code: 'deleted',
        message: 'The entry is deleted. Restore it first.',
        details: null,
      },
    });
  });
});

describe('request validation', () => {
  it('returns 400 in the error shape and names a missing field', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake);
    const res = await call(app, token, '/api/log/water', {
      method: 'POST',
      body: {unit: 'glass'},
    });
    expect(res.status).toBe(400);
    const body = await responseJson<ErrorResponseBody>(res);
    expect(body.error.code).toBe('invalid_input');
    expect(body.error.message).toContain('amount');
    expect(Array.isArray(body.error.details)).toBe(true);
    expect(fake.calls).toEqual([]);
  });

  it.each([{}, {status: 'done'}])(
    'names each status for the day body %o',
    async body => {
      const {app, token} = makeApp(new FakeCrumb());
      const res = await call(app, token, '/api/days/2026-12-26', {
        method: 'PUT',
        body,
      });
      expect(res.status).toBe(400);
      const {error} = await responseJson<ErrorResponseBody>(res);
      expect(error.message).toContain('complete, incomplete, fast or null');
      expect(error.message).toContain('null clears');
    },
  );

  it.each([
    'nutrients=iron',
    'nutrients=kcal&nutrients=iron_mg',
    'nutrients=',
    `nutrients=${Array.from({length: 13}, () => 'kcal').join(',')}`,
  ])('says what to send for %s', async query => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake);
    const res = await call(app, token, `/api/metrics?${query}`);
    expect(res.status).toBe(400);
    const {error} = await responseJson<ErrorResponseBody>(res);
    expect(error.message).toContain('for example kcal,iron_mg');
    expect(fake.calls).toEqual([]);
  });

  it('accepts spaces after the commas of the nutrients', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake);
    const res = await call(
      app,
      token,
      '/api/metrics?nutrients=kcal,%20iron_mg,+water_ml',
    );
    expect(res.status).toBe(200);
    expect(fake.calls[0]?.input).toMatchObject({
      nutrients: ['kcal', 'iron_mg', 'water_ml'],
    });
  });

  it('returns 400 for a body that is valid JSON but not an object', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake);
    const res = await call(app, token, '/api/foods', {
      method: 'POST',
      rawBody: 'null',
    });
    expect(res.status).toBe(400);
    const body = await responseJson<ErrorResponseBody>(res);
    expect(body.error.code).toBe('invalid_input');
    expect(fake.calls).toEqual([]);
  });

  it('returns 400 with the same shape for malformed JSON', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake);
    const res = await call(app, token, '/api/foods', {
      method: 'POST',
      rawBody: '{"name":',
    });
    expect(res.status).toBe(400);
    expect(await responseJson<ErrorResponseBody>(res)).toEqual({
      error: {
        code: 'invalid_input',
        message: 'Request body must be valid JSON.',
        details: null,
      },
    });
    expect(fake.calls).toEqual([]);
  });

  const invalidBodies: ReadonlyArray<{
    name: string;
    path: string;
    method: 'POST' | 'PATCH' | 'PUT';
    body: unknown;
    field: string;
  }> = [
    {
      name: 'unknown top-level food field',
      path: '/api/foods',
      method: 'POST',
      body: {name: 'Test', nmae: 'bad'},
      field: 'nmae',
    },
    {
      name: 'unknown food nutrients field',
      path: '/api/foods',
      method: 'POST',
      body: {name: 'Test', nutrients: {kcal: 1, oops: 1}},
      field: 'oops',
    },
    {
      name: 'unknown serving weight field',
      path: '/api/foods',
      method: 'POST',
      body: {
        name: 'Test',
        serving_weights: [{unit: 'g', grams: 1, oops: 1}],
      },
      field: 'oops',
    },
    {
      name: 'unknown log item field',
      path: '/api/log/food',
      method: 'POST',
      body: {items: [{words: 'dal', oops: 1}]},
      field: 'oops',
    },
    {
      name: 'unknown log item nutrients field',
      path: '/api/log/food',
      method: 'POST',
      body: {items: [{words: 'dal', nutrients: {kcal: 1, oops: 1}}]},
      field: 'oops',
    },
    {
      name: 'unknown log changes field',
      path: '/api/log/food',
      method: 'POST',
      body: {
        items: [{words: 'dal', changes: {add: [{name: 'x', oops: 1}]}}],
      },
      field: 'oops',
    },
    {
      name: 'unknown recipe ingredient field',
      path: '/api/recipes',
      method: 'POST',
      body: {
        name: 'Recipe',
        ingredients: [{food_key: 'own:testfood01', oops: 1}],
      },
      field: 'oops',
    },
    {
      name: 'unknown recipe link field',
      path: '/api/recipes',
      method: 'POST',
      body: {
        name: 'Recipe',
        links: [{url: 'https://example.com/v', oops: 1}],
      },
      field: 'oops',
    },
    {
      name: 'unknown recipe scale field',
      path: '/api/recipes',
      method: 'POST',
      body: {name: 'Recipe', scale: {servings: 2, oops: 1}},
      field: 'oops',
    },
    {
      name: 'unknown meal item field',
      path: '/api/meals',
      method: 'POST',
      body: {
        name: 'Meal',
        items: [{food_key: 'own:testfood01', oops: 1}],
      },
      field: 'oops',
    },
    {
      name: 'unknown menu restaurant field',
      path: '/api/menu-items',
      method: 'PUT',
      body: {
        restaurant: {name: 'Cafe', oops: 1},
        name: 'Latte',
        sizes: [{label: 'Regular'}],
      },
      field: 'oops',
    },
    {
      name: 'unknown menu size field',
      path: '/api/menu-items',
      method: 'PUT',
      body: {
        restaurant: {name: 'Cafe'},
        name: 'Latte',
        sizes: [{label: 'Regular', oops: 1}],
      },
      field: 'oops',
    },
    {
      name: 'unknown menu source field',
      path: '/api/menu-items',
      method: 'PUT',
      body: {
        restaurant: {name: 'Cafe'},
        name: 'Latte',
        sizes: [
          {
            label: 'Regular',
            source: {
              kind: 'estimate',
              checked_on: '2026-12-27',
              oops: 1,
            },
          },
        ],
      },
      field: 'oops',
    },
    {
      name: 'unknown goal field',
      path: '/api/goals',
      method: 'PUT',
      body: {
        goals: [
          {
            metric: 'kcal',
            kind: 'target',
            amount: 2000,
            start_date: '2026-12-27',
            oops: 1,
          },
        ],
      },
      field: 'oops',
    },
    {
      name: 'unknown settings field',
      path: '/api/settings',
      method: 'PUT',
      body: {day_start: '00:00', oops: 1},
      field: 'oops',
    },
    {
      name: 'unknown meal start field',
      path: '/api/settings',
      method: 'PUT',
      body: {meal_times: [{time: '05:00', meal: 'breakfast', oops: 1}]},
      field: 'oops',
    },
    {
      name: 'unknown update nutrients field',
      path: '/api/log/entry%3Atestentry01',
      method: 'PATCH',
      body: {nutrients: {kcal: 1, oops: 1}},
      field: 'oops',
    },
    {
      name: 'unknown import field',
      path: '/api/log/import',
      method: 'POST',
      body: {entries: [{client_id: 'import-1'}], oops: 1},
      field: 'oops',
    },
    {
      name: 'unknown import entry field',
      path: '/api/log/import',
      method: 'POST',
      body: {entries: [{client_id: 'import-1', oops: 1}]},
      field: 'oops',
    },
    {
      name: 'unknown import water field',
      path: '/api/log/import',
      method: 'POST',
      body: {
        entries: [
          {client_id: 'import-1', water: {amount: 1, unit: 'glass', oops: 1}},
        ],
      },
      field: 'oops',
    },
    {
      name: 'unknown import nutrients field',
      path: '/api/log/import',
      method: 'POST',
      body: {
        entries: [{client_id: 'import-1', nutrients: {kcal: 1, oops: 1}}],
      },
      field: 'oops',
    },
    {
      name: 'unknown import changes field',
      path: '/api/log/import',
      method: 'POST',
      body: {
        entries: [
          {client_id: 'import-1', changes: {add: [{name: 'x', oops: 1}]}},
        ],
      },
      field: 'oops',
    },
  ];

  for (const testCase of invalidBodies) {
    it(`rejects ${testCase.name}`, async () => {
      const fake = new FakeCrumb();
      const {app, token} = makeApp(fake);
      const res = await call(app, token, testCase.path, {
        method: testCase.method,
        body: testCase.body,
      });
      expect(res.status).toBe(400);
      const body = await responseJson<ErrorResponseBody>(res);
      expect(body.error.code).toBe('invalid_input');
      expect(body.error.message).toContain(testCase.field);
      expect(Array.isArray(body.error.details)).toBe(true);
      expect(fake.calls).toEqual([]);
    });
  }
});

describe('null, deleted and repeated requests', () => {
  it('keeps nulls in a request and in a response, never turning them into 0', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake);
    const res = await call(app, token, '/api/foods', {
      method: 'POST',
      body: {
        name: 'Null Food',
        brand: null,
        serving_grams: null,
        nutrients: {kcal: null},
        source_url: null,
        source_note: null,
      },
    });
    expect(res.status).toBe(200);
    expect(fake.calls[0]?.input).toEqual({
      name: 'Null Food',
      brand: null,
      serving_grams: null,
      nutrients: {kcal: null},
      source_url: null,
      source_note: null,
    });
    const body = await responseJson<{brand: unknown; source_url: unknown}>(res);
    expect(body.brand).toBeNull();
    expect(body.source_url).toBeNull();

    const patch = await call(app, token, '/api/log/entry%3Atestentry01', {
      method: 'PATCH',
      body: {grams: null, nutrients: {kcal: null}},
    });
    expect(patch.status).toBe(200);
    expect(fake.calls[1]?.input).toEqual({
      id: 'entry:testentry01',
      grams: null,
      nutrients: {kcal: null},
    });
  });

  it('returns a deleted item when include_deleted is true', async () => {
    const fake = new FakeCrumb();
    fake.getItemResult = {
      own_foods: [{...OWN_FOOD, deleted: true}],
      total: 1,
    };
    const {app, token} = makeApp(fake, 'read');
    const res = await call(
      app,
      token,
      '/api/items/own%3Atestfood01?include_deleted=true',
    );
    expect(res.status).toBe(200);
    expect(fake.calls[0]?.input).toMatchObject({
      id: 'own:testfood01',
      include_deleted: true,
    });
    const body = await responseJson<{
      own_foods: Array<{deleted: boolean}>;
    }>(res);
    expect(body.own_foods[0]?.deleted).toBe(true);
  });

  it('reports changed false when deleting an item that is already deleted', async () => {
    const fake = new FakeCrumb();
    fake.removeResult = {...REMOVE_OUTPUT, deleted: true, changed: false};
    const {app, token} = makeApp(fake);
    const res = await call(app, token, '/api/items/own%3Atestfood01', {
      method: 'DELETE',
    });
    expect(res.status).toBe(200);
    const body = await responseJson<{deleted: boolean; changed: boolean}>(res);
    expect(body.deleted).toBe(true);
    expect(body.changed).toBe(false);
  });

  it('returns 200 with logged false when log_food wrote nothing', async () => {
    const fake = new FakeCrumb();
    fake.logFoodResult = {
      logged: false,
      entries: [],
      unsure: [
        {
          index: 0,
          words: 'dal',
          sure: false,
          not_sure_because: ['several foods match'],
          candidates: [],
        },
      ],
      assumed: [],
      item_assumed: [{index: 0, assumed: []}],
      days: [],
      notes: [],
      day: null,
    };
    const {app, token} = makeApp(fake);
    const res = await call(app, token, '/api/log/food', {
      method: 'POST',
      body: {items: [{words: 'dal'}]},
    });
    expect(res.status).toBe(200);
    const body = await responseJson<{logged: boolean}>(res);
    expect(body.logged).toBe(false);
    expect(fake.calls).toHaveLength(1);
  });

  const repeatCases = [
    {
      name: 'log food',
      path: '/api/log/food',
      method: 'POST' as const,
      headerBody: {items: [{words: 'dal'}]},
      body: {items: [{words: 'dal'}], repeat_key: 'body-key'},
    },
    {
      name: 'log water',
      path: '/api/log/water',
      method: 'POST' as const,
      headerBody: {amount: 1, unit: 'glass'},
      body: {amount: 1, unit: 'glass', repeat_key: 'body-key'},
    },
    {
      name: 'update log',
      path: '/api/log/entry%3Atestentry01',
      method: 'PATCH' as const,
      headerBody: {name: 'Changed'},
      body: {name: 'Changed', repeat_key: 'body-key'},
    },
    {
      name: 'copy log',
      path: '/api/log/copy',
      method: 'POST' as const,
      headerBody: {from_day: '2026-12-27', to_day: '2026-12-28'},
      body: {
        from_day: '2026-12-27',
        to_day: '2026-12-28',
        repeat_key: 'body-key',
      },
    },
  ];

  for (const repeatCase of repeatCases) {
    it(`uses Idempotency-Key as repeat_key for ${repeatCase.name}`, async () => {
      const fake = new FakeCrumb();
      const {app, token} = makeApp(fake);
      const headerRes = await call(app, token, repeatCase.path, {
        method: repeatCase.method,
        body: repeatCase.headerBody,
        headers: {'Idempotency-Key': 'header-key'},
      });
      expect(headerRes.status).toBe(200);
      expect(fake.calls[0]?.input).toMatchObject({
        repeat_key: 'header-key',
      });

      const bodyRes = await call(app, token, repeatCase.path, {
        method: repeatCase.method,
        body: repeatCase.body,
        headers: {'Idempotency-Key': 'header-key'},
      });
      expect(bodyRes.status).toBe(200);
      expect(fake.calls[1]?.input).toMatchObject({repeat_key: 'body-key'});
    });
  }
});

describe('OpenAPI document', () => {
  it('contains every route and passes a basic structure check', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake, 'read');
    const res = await call(app, token, '/api/openapi.json');
    expect(res.status).toBe(200);
    const doc = await responseJson<OpenApiDocLike>(res);

    expect(doc.openapi).toMatch(/^3\./);
    expect(doc.info.title).toBeTypeOf('string');
    expect(doc.info.version).toBeTypeOf('string');
    expect(doc.paths).toBeTypeOf('object');
    expect(doc.components.schemas).toBeTypeOf('object');

    const expectedOperations = [
      ...new Set(
        ROUTE_TABLE.map(route => `${route.method} ${route.openApiPath}`),
      ),
    ].sort();
    const actualOperations = Object.entries(doc.paths)
      .flatMap(([path, item]) =>
        Object.entries(item).map(
          ([method]) => `${method.toUpperCase()} ${path}`,
        ),
      )
      .sort();
    expect(actualOperations).toEqual(expectedOperations);

    for (const route of ROUTE_TABLE) {
      const operation =
        doc.paths[route.openApiPath]?.[route.method.toLowerCase()];
      expect(operation).toBeDefined();
      expect(operation?.summary).toEqual(expect.any(String));
      expect(operation?.summary?.length).toBeGreaterThan(0);
      expect(operation?.responses?.['200']).toBeDefined();
      for (const status of ['400', '401', '404', '409', '422', '500', '503']) {
        expect(operation?.responses?.[status]).toBeDefined();
      }
      if (route.write) {
        expect(operation?.responses?.['403']).toBeDefined();
      } else {
        expect(operation?.responses?.['403']).toBeUndefined();
      }
      for (const response of Object.values(operation?.responses ?? {})) {
        expect(response.description).toEqual(expect.any(String));
      }
      expect(
        operation?.responses?.['400']?.content?.['application/json']?.schema
          ?.$ref,
      ).toBe('#/components/schemas/ErrorResponse');
    }

    const componentNames = [
      'FoodItem',
      'SearchFoodOutput',
      'LogFoodInput',
      'ImportLogInput',
      'ImportLogOutput',
      'LogEntry',
      'WaterEntry',
      'Recipe',
      'SavedMeal',
      'MenuItem',
      'Goal',
      'SettingsOutput',
      'SaveSettingsInput',
      'Nutrients',
      'ErrorResponse',
      'FoodSource',
      'ListSourcesOutput',
    ];
    for (const name of componentNames) {
      expect(doc.components.schemas).toHaveProperty(name);
    }
    expect(doc.components.schemas['SaveFoodInput']?.additionalProperties).toBe(
      false,
    );

    const saveFood = doc.paths['/api/foods']?.['post'];
    expect(
      saveFood?.requestBody?.content?.['application/json']?.schema?.$ref,
    ).toBe('#/components/schemas/SaveFoodInput');
    expect(
      saveFood?.responses?.['200']?.content?.['application/json']?.schema?.$ref,
    ).toBe('#/components/schemas/OwnFood');

    const search = doc.paths['/api/foods/search']?.['get'];
    expect(
      search?.responses?.['200']?.content?.['application/json']?.schema?.$ref,
    ).toBe('#/components/schemas/SearchFoodOutput');

    const importLog = doc.paths['/api/log/import']?.['post'];
    expect(
      importLog?.requestBody?.content?.['application/json']?.schema?.$ref,
    ).toBe('#/components/schemas/ImportLogInput');
    expect(
      importLog?.responses?.['200']?.content?.['application/json']?.schema
        ?.$ref,
    ).toBe('#/components/schemas/ImportLogOutput');

    const settings = doc.paths['/api/settings']?.['get'];
    expect(
      settings?.responses?.['200']?.content?.['application/json']?.schema?.$ref,
    ).toBe('#/components/schemas/SettingsOutput');

    const sources = doc.paths['/api/sources']?.['get'];
    expect(
      sources?.responses?.['200']?.content?.['application/json']?.schema?.$ref,
    ).toBe('#/components/schemas/ListSourcesOutput');
  });
});

describe('list query fields', () => {
  it('passes sort and tag to the list', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake, 'read');
    const res = await call(
      app,
      token,
      '/api/items?list=recipe&sort=last_eaten&tag=quick',
    );
    expect(res.status).toBe(200);
    expect(fake.calls).toEqual([
      {
        method: 'getItem',
        input: {
          list: 'recipe',
          sort: 'last_eaten',
          tag: 'quick',
          include_deleted: false,
          limit: 25,
          offset: 0,
        },
      },
    ]);
  });
});

describe('image routes in OpenAPI', () => {
  it('documents raw image content types and the image size query', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake, 'read');
    const res = await call(app, token, '/api/openapi.json');
    const doc = await responseJson<OpenApiDocLike>(res);
    const add = doc.paths['/api/images']?.['post'];
    expect(Object.keys(add?.requestBody?.content ?? {})).toEqual([
      'image/jpeg',
      'image/png',
      'image/webp',
    ]);
    expect(doc.paths['/api/images/{id}']?.['get']).toBeDefined();
    expect(doc.paths['/api/images/{id}']?.['patch']).toBeDefined();
    expect(doc.paths['/api/images/{id}']?.['delete']).toBeDefined();
    expect(doc.paths['/api/images/{id}/restore']?.['post']).toBeDefined();
  });
});

describe('food sources route', () => {
  it('serves the source list to a read token', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake, 'read');
    const res = await call(app, token, '/api/sources');
    expect(res.status).toBe(200);
    expect(await responseJson<ReturnType<Crumb['listSources']>>(res)).toEqual(
      LIST_SOURCES_OUTPUT,
    );
    expect(fake.calls).toEqual([{method: 'listSources', input: undefined}]);
  });
});

describe('a recipe shown scaled', () => {
  it.each([
    ['servings=4', {servings: 4}],
    ['factor=0.5', {factor: 0.5}],
  ])('passes %s on', async (query, scale) => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake, 'read');
    const res = await call(app, token, `/api/items/recipe%3Aabc?${query}`);
    expect(res.status).toBe(200);
    expect(JSON.parse(JSON.stringify(fake.calls))).toMatchObject([
      {input: {id: 'recipe:abc', scale}},
    ]);
  });

  it.each(['servings=4&factor=2', 'servings=0', 'factor=many'])(
    'refuses %s',
    async query => {
      const fake = new FakeCrumb();
      const {app, token} = makeApp(fake, 'read');
      const res = await call(app, token, `/api/items/recipe%3Aabc?${query}`);
      expect(res.status).toBe(400);
      expect(fake.calls).toEqual([]);
    },
  );

  it('the document says that every route needs a bearer token', async () => {
    const {app, token} = makeApp(new FakeCrumb(), 'read');
    const res = await call(app, token, '/api/openapi.json');
    expect(await res.json()).toMatchObject({
      security: [{bearer: []}],
      components: {
        securitySchemes: {bearer: {type: 'http', scheme: 'bearer'}},
      },
    });
  });
});

describe('repeat keys and versions in REST', () => {
  it.each(['', 'x'.repeat(201)])(
    'refuses a header that is empty or too long',
    async key => {
      const {app, token} = makeApp(new FakeCrumb());
      const res = await call(app, token, '/api/items/own%3Atestfood01', {
        method: 'DELETE',
        headers: {'Idempotency-Key': key},
      });
      expect(res.status).toBe(400);
      expect(
        (await responseJson<{error: {code: string}}>(res)).error.code,
      ).toBe('invalid_input');
    },
  );

  const HEADERS = {'Idempotency-Key': 'key-1'};
  const LINES = [{food_key: 'demo:1', amount: 150, unit: 'g'}];

  it.each([
    ['POST', '/api/foods', {name: 'Test Food'}, {}],
    [
      'PATCH',
      '/api/foods/own%3Atestfood01',
      {version: 1},
      {id: 'own:testfood01', version: 1},
    ],
    ['POST', '/api/recipes', {name: 'Test', ingredients: LINES}, {}],
    [
      'PATCH',
      '/api/recipes/recipe%3Atestrecipe01',
      {version: 1},
      {id: 'recipe:testrecipe01'},
    ],
    ['POST', '/api/meals', {name: 'Test', items: LINES}, {}],
    [
      'PATCH',
      '/api/meals/meal%3Atestmeal01',
      {version: 1},
      {id: 'meal:testmeal01'},
    ],
    [
      'PUT',
      '/api/days/2026-12-26',
      {status: 'fast', version: 0},
      {food_day: '2026-12-26', version: 0},
    ],
    [
      'DELETE',
      '/api/items/own%3Atestfood01?version=3',
      undefined,
      {id: 'own:testfood01', version: 3},
    ],
    [
      'POST',
      '/api/items/own%3Atestfood01/restore?version=3',
      undefined,
      {id: 'own:testfood01', version: 3},
    ],
    [
      'DELETE',
      '/api/images/image%3Atestimage01',
      undefined,
      {id: 'image:testimage01'},
    ],
    [
      'POST',
      '/api/images/image%3Atestimage01/restore?version=1',
      undefined,
      {id: 'image:testimage01', version: 1},
    ],
  ])('passes the header of %s %s', async (method, path, body, expected) => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake);
    const res = await call(app, token, path, {
      method: method as 'POST',
      body,
      headers: HEADERS,
    });
    expect(res.status).toBe(200);
    expect(fake.calls[0]?.input).toMatchObject({
      ...expected,
      repeat_key: 'key-1',
    });
  });

  it.each(['version=x', 'version=-1', 'version=1.5', 'other=1'])(
    'refuses the query %s of a delete',
    async query => {
      const fake = new FakeCrumb();
      const {app, token} = makeApp(fake);
      const res = await call(
        app,
        token,
        `/api/items/own%3Atestfood01?${query}`,
        {method: 'DELETE'},
      );
      expect(res.status).toBe(400);
      expect(fake.calls).toEqual([]);
    },
  );

  it('refuses the header and repeat_key for a menu item', async () => {
    const fake = new FakeCrumb();
    const {app, token} = makeApp(fake);
    const body = {
      restaurant: {name: 'Test Restaurant'},
      name: 'Test Item',
      sizes: [{label: 'Regular', nutrients: {kcal: 300}}],
    };
    for (const init of [
      {method: 'PUT' as const, body, headers: HEADERS},
      {method: 'PUT' as const, body: {...body, repeat_key: 'key-1'}},
    ]) {
      const res = await call(app, token, '/api/menu-items', init);
      expect(res.status).toBe(400);
      expect((await responseJson<ErrorResponseBody>(res)).error.code).toBe(
        'invalid_input',
      );
    }
    expect(fake.calls).toEqual([]);
  });
});
