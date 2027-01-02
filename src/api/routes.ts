/** @fileoverview The REST routes and the OpenAPI document. */
import {createRoute, type OpenAPIHono} from '@hono/zod-openapi';
import {z, type ZodType} from 'zod';
import type {Crumb} from '../core/contracts/crumb.ts';
import type {AppEnv} from '../server/app.ts';
import * as commonSchemas from '../schemas/common.ts';
import * as foodSchemas from '../schemas/foods.ts';
import * as imageSchemas from '../schemas/images.ts';
import * as importSchemas from '../schemas/import_log.ts';
import * as itemSchemas from '../schemas/items.ts';
import * as logSchemas from '../schemas/log.ts';
import * as metricsSchemas from '../schemas/metrics.ts';
import * as recipeSchemas from '../schemas/recipes.ts';
import * as restaurantSchemas from '../schemas/restaurants.ts';
import * as settingsSchemas from '../schemas/settings.ts';
import * as sourceSchemas from '../schemas/sources.ts';
import {CrumbError} from '../core/contracts/errors.ts';
import {
  crumbErrorResponse,
  jsonBody,
  jsonBodyGuard,
  okResponse,
  repeatKeyGuard,
  runApi,
  useInputErrors,
  withRepeatKey,
  writeGuard,
} from './http_helpers.ts';
import {createApiSchemas, versionQuerySchema} from './schemas.ts';
import {VERSION} from '../version.ts';

function isZodType(value: unknown): value is ZodType {
  return (
    typeof value === 'object' &&
    value !== null &&
    'safeParse' in value &&
    typeof value.safeParse === 'function'
  );
}

function componentName(exportName: string): string {
  const base = exportName.endsWith('Schema')
    ? exportName.slice(0, -'Schema'.length)
    : exportName;
  return `${base.charAt(0).toUpperCase()}${base.slice(1)}`;
}

/** Builds and mounts every REST route and the OpenAPI document. */
export function mountApi(app: OpenAPIHono<AppEnv>, crumb: Crumb): void {
  useInputErrors(app);
  app.use('/api/*', repeatKeyGuard);

  const api = createApiSchemas();
  const registered = new Map<string, ZodType>();

  function named<T extends ZodType>(name: string, schema: T): T {
    const existing = registered.get(name);
    if (existing !== undefined) return existing as T;
    const result = app.openAPIRegistry.register(name, schema.clone());
    registered.set(name, result);
    return result;
  }

  const body = {
    logFood: named('LogFoodInput', api.body.logFood),
    logWater: named('LogWaterInput', api.body.logWater),
    importLog: named('ImportLogInput', api.body.importLog),
    updateEntry: named('UpdateEntryInput', api.body.updateEntry),
    copyEntries: named('CopyEntriesInput', api.body.copyEntries),
    saveFood: named('SaveFoodInput', api.body.saveFood),
    saveRecipe: named('SaveRecipeInput', api.body.saveRecipe),
    saveMeal: named('SaveMealInput', api.body.saveMeal),
    saveMenuItem: named('SaveMenuItemInput', api.body.saveMenuItem),
    setGoal: named('SetGoalInput', api.body.setGoal),
    saveSettings: named('SaveSettingsInput', api.body.saveSettings),
    setDay: named('SetDayBody', api.body.setDay),
  };
  const output = {
    searchFood: named('SearchFoodOutput', foodSchemas.searchFoodOutputSchema),
    getItem: named('GetItemOutput', itemSchemas.getItemOutputSchema),
    logFood: named('LogFoodOutput', logSchemas.logFoodOutputSchema),
    logWater: named('LogWaterOutput', logSchemas.logWaterOutputSchema),
    importLog: named('ImportLogOutput', importSchemas.importLogOutputSchema),
    updateEntry: named('UpdateEntryOutput', logSchemas.updateEntryOutputSchema),
    copyEntries: named('CopyEntriesOutput', logSchemas.copyEntriesOutputSchema),
    getLog: named('GetLogOutput', logSchemas.getLogOutputSchema),
    ownFood: named('OwnFood', foodSchemas.ownFoodSchema),
    saveRecipe: named('SaveRecipeOutput', recipeSchemas.saveRecipeOutputSchema),
    savedMeal: named('SavedMeal', recipeSchemas.savedMealSchema),
    menuItem: named('MenuItem', restaurantSchemas.menuItemSchema),
    setGoal: named('SetGoalOutput', logSchemas.setGoalOutputSchema),
    settings: named('SettingsOutput', settingsSchemas.settingsOutputSchema),
    remove: named('RemoveOutput', itemSchemas.removeOutputSchema),
    sources: named('ListSourcesOutput', sourceSchemas.listSourcesOutputSchema),
    setDay: named('SetDayOutput', logSchemas.setDayOutputSchema),
    getMetrics: named(
      'GetMetricsOutput',
      metricsSchemas.getMetricsOutputSchema,
    ),
  };
  const errorSchema = named(
    'ErrorResponse',
    z.object({
      error: z.object({
        code: z.string(),
        message: z.string(),
        details: z.unknown(),
      }),
    }),
  );

  for (const module of [
    commonSchemas,
    foodSchemas,
    imageSchemas,
    importSchemas,
    itemSchemas,
    logSchemas,
    metricsSchemas,
    recipeSchemas,
    restaurantSchemas,
    settingsSchemas,
    sourceSchemas,
  ]) {
    for (const [exportName, value] of Object.entries(module)) {
      if (isZodType(value)) named(componentName(exportName), value);
    }
  }

  const errorResponse = (description: string) => ({
    description,
    content: {'application/json': {schema: errorSchema}},
  });
  const commonErrors = {
    400: errorResponse('Invalid input.'),
    401: errorResponse('Missing or invalid bearer token.'),
    404: errorResponse('Item not found.'),
    409: errorResponse('Conflict.'),
    422: errorResponse('The request cannot be applied.'),
    503: errorResponse('Catalog is missing.'),
    500: {description: 'Unexpected internal error.'},
  };
  const writeErrors = {
    ...commonErrors,
    403: errorResponse('A write-scoped token is required.'),
  };

  const itemIdParam = z.object({id: itemSchemas.itemIdSchema});
  const foodIdParam = z.object({id: commonSchemas.foodKeySchema});
  const logIdParam = z.object({id: logSchemas.logIdSchema});
  const dayParam = z.object({food_day: commonSchemas.foodDaySchema});

  const searchRoute = createRoute({
    method: 'get',
    path: '/api/foods/search',
    summary: 'Search foods',
    request: {query: api.query.searchFood},
    responses: {
      200: okResponse(output.searchFood, 'Search results.'),
      ...commonErrors,
    },
  });
  app.openapi(searchRoute, c =>
    runApi(c, () => crumb.searchFood(c.req.valid('query'))),
  );

  const getItemRoute = createRoute({
    method: 'get',
    path: '/api/items/{id}',
    summary: 'Get one item by ID',
    request: {params: itemIdParam, query: api.query.itemById},
    responses: {
      200: okResponse(output.getItem, 'The item.'),
      ...commonErrors,
    },
  });
  app.openapi(getItemRoute, c => {
    const {servings, factor, ...query} = c.req.valid('query');
    const {id} = c.req.valid('param');
    const isScaled = servings !== undefined || factor !== undefined;
    return runApi(c, () =>
      crumb.getItem({
        ...query,
        id,
        ...(isScaled ? {scale: {servings, factor}} : {}),
      }),
    );
  });

  const listItemsRoute = createRoute({
    method: 'get',
    path: '/api/items',
    summary: 'List saved items of one kind',
    request: {query: api.query.items},
    responses: {
      200: okResponse(output.getItem, 'One page of items.'),
      ...commonErrors,
    },
  });
  app.openapi(listItemsRoute, c =>
    runApi(c, () => crumb.getItem(c.req.valid('query'))),
  );

  const listSourcesRoute = createRoute({
    method: 'get',
    path: '/api/sources',
    summary: 'List food sources',
    responses: {
      200: okResponse(output.sources, 'The food sources of the catalog.'),
      ...commonErrors,
    },
  });
  app.openapi(listSourcesRoute, c => runApi(c, () => crumb.listSources()));

  const logFoodRoute = createRoute({
    method: 'post',
    path: '/api/log/food',
    summary: 'Log one to fifteen food items',
    middleware: [writeGuard, jsonBodyGuard],
    request: {body: jsonBody(body.logFood)},
    responses: {
      200: okResponse(output.logFood, 'The log answer.'),
      ...writeErrors,
    },
  });
  app.openapi(logFoodRoute, c =>
    runApi(c, () => crumb.logFood(withRepeatKey(c, c.req.valid('json')))),
  );

  const logWaterRoute = createRoute({
    method: 'post',
    path: '/api/log/water',
    summary: 'Log water',
    middleware: [writeGuard, jsonBodyGuard],
    request: {body: jsonBody(body.logWater)},
    responses: {
      200: okResponse(output.logWater, 'The water entry and day.'),
      ...writeErrors,
    },
  });
  app.openapi(logWaterRoute, c =>
    runApi(c, () => crumb.logWater(withRepeatKey(c, c.req.valid('json')))),
  );

  const updateLogRoute = createRoute({
    method: 'patch',
    path: '/api/log/{id}',
    summary: 'Correct or move a food or water entry',
    middleware: [writeGuard, jsonBodyGuard],
    request: {
      params: logIdParam,
      body: jsonBody(body.updateEntry),
    },
    responses: {
      200: okResponse(output.updateEntry, 'The changed entries and days.'),
      ...writeErrors,
    },
  });
  app.openapi(updateLogRoute, c => {
    const params = c.req.valid('param');
    const input = withRepeatKey(c, {...c.req.valid('json'), id: params.id});
    return runApi(c, () => crumb.updateEntry(input));
  });

  const copyLogRoute = createRoute({
    method: 'post',
    path: '/api/log/copy',
    summary: 'Copy entries, exact versions, a meal or a whole day',
    middleware: [writeGuard, jsonBodyGuard],
    request: {body: jsonBody(body.copyEntries)},
    responses: {
      200: okResponse(output.copyEntries, 'The copied entries and day.'),
      ...writeErrors,
    },
  });
  app.openapi(copyLogRoute, c =>
    runApi(c, () => crumb.copyEntries(withRepeatKey(c, c.req.valid('json')))),
  );

  const importLogRoute = createRoute({
    method: 'post',
    path: '/api/log/import',
    summary: 'Import entries from another log',
    middleware: [writeGuard, jsonBodyGuard],
    request: {body: jsonBody(body.importLog)},
    responses: {
      200: okResponse(
        output.importLog,
        'The import result and the food days that changed.',
      ),
      ...writeErrors,
    },
  });
  app.openapi(importLogRoute, c =>
    runApi(c, () => crumb.importLog(c.req.valid('json'))),
  );

  const getLogRoute = createRoute({
    method: 'get',
    path: '/api/log',
    summary: 'Read a day, a range or averages',
    request: {query: api.query.log},
    responses: {
      200: okResponse(output.getLog, 'The log and day totals.'),
      ...commonErrors,
    },
  });
  app.openapi(getLogRoute, c =>
    runApi(c, () => crumb.getLog(c.req.valid('query'))),
  );

  const saveFoodRoute = createRoute({
    method: 'post',
    path: '/api/foods',
    summary: 'Create an own food',
    middleware: [writeGuard, jsonBodyGuard],
    request: {body: jsonBody(body.saveFood)},
    responses: {
      200: okResponse(output.ownFood, 'The saved own food.'),
      ...writeErrors,
    },
  });
  app.openapi(saveFoodRoute, c =>
    runApi(c, () => crumb.saveFood(withRepeatKey(c, c.req.valid('json')))),
  );

  const updateFoodRoute = createRoute({
    method: 'patch',
    path: '/api/foods/{id}',
    summary: 'Edit an own food',
    middleware: [writeGuard, jsonBodyGuard],
    request: {params: foodIdParam, body: jsonBody(body.saveFood)},
    responses: {
      200: okResponse(output.ownFood, 'The saved own food.'),
      ...writeErrors,
    },
  });
  app.openapi(updateFoodRoute, c => {
    const params = c.req.valid('param');
    return runApi(c, () =>
      crumb.saveFood(withRepeatKey(c, {...c.req.valid('json'), id: params.id})),
    );
  });

  const saveRecipeRoute = createRoute({
    method: 'post',
    path: '/api/recipes',
    summary: 'Create a recipe',
    middleware: [writeGuard, jsonBodyGuard],
    request: {body: jsonBody(body.saveRecipe)},
    responses: {
      200: okResponse(output.saveRecipe, 'The saved recipe and changes.'),
      ...writeErrors,
    },
  });
  app.openapi(saveRecipeRoute, c =>
    runApi(c, () => crumb.saveRecipe(withRepeatKey(c, c.req.valid('json')))),
  );

  const updateRecipeRoute = createRoute({
    method: 'patch',
    path: '/api/recipes/{id}',
    summary: 'Edit a recipe',
    middleware: [writeGuard, jsonBodyGuard],
    request: {params: foodIdParam, body: jsonBody(body.saveRecipe)},
    responses: {
      200: okResponse(output.saveRecipe, 'The saved recipe and changes.'),
      ...writeErrors,
    },
  });
  app.openapi(updateRecipeRoute, c => {
    const params = c.req.valid('param');
    return runApi(c, () =>
      crumb.saveRecipe(
        withRepeatKey(c, {...c.req.valid('json'), id: params.id}),
      ),
    );
  });

  const saveMealRoute = createRoute({
    method: 'post',
    path: '/api/meals',
    summary: 'Create a saved meal',
    middleware: [writeGuard, jsonBodyGuard],
    request: {body: jsonBody(body.saveMeal)},
    responses: {
      200: okResponse(output.savedMeal, 'The saved meal.'),
      ...writeErrors,
    },
  });
  app.openapi(saveMealRoute, c =>
    runApi(c, () => crumb.saveMeal(withRepeatKey(c, c.req.valid('json')))),
  );

  const updateMealRoute = createRoute({
    method: 'patch',
    path: '/api/meals/{id}',
    summary: 'Edit a saved meal',
    middleware: [writeGuard, jsonBodyGuard],
    request: {params: foodIdParam, body: jsonBody(body.saveMeal)},
    responses: {
      200: okResponse(output.savedMeal, 'The saved meal.'),
      ...writeErrors,
    },
  });
  app.openapi(updateMealRoute, c => {
    const params = c.req.valid('param');
    return runApi(c, () =>
      crumb.saveMeal(withRepeatKey(c, {...c.req.valid('json'), id: params.id})),
    );
  });

  const saveMenuItemRoute = createRoute({
    method: 'put',
    path: '/api/menu-items',
    summary: 'Create or update a menu item',
    middleware: [writeGuard, jsonBodyGuard],
    request: {body: jsonBody(body.saveMenuItem)},
    responses: {
      200: okResponse(output.menuItem, 'The saved menu item.'),
      ...writeErrors,
    },
  });
  app.openapi(saveMenuItemRoute, c => {
    if (c.req.header('idempotency-key') !== undefined) {
      return crumbErrorResponse(
        c,
        new CrumbError(
          'invalid_input',
          'Menu items cannot have a repeat key. Remove the Idempotency-Key header and send the call again.',
        ),
      );
    }
    return runApi(c, () => crumb.saveMenuItem(c.req.valid('json')));
  });

  const setGoalRoute = createRoute({
    method: 'put',
    path: '/api/goals',
    summary: 'Set goals',
    middleware: [writeGuard, jsonBodyGuard],
    request: {body: jsonBody(body.setGoal)},
    responses: {
      200: okResponse(output.setGoal, 'The goals in effect.'),
      ...writeErrors,
    },
  });
  app.openapi(setGoalRoute, c =>
    runApi(c, () => crumb.setGoal(c.req.valid('json'))),
  );

  const getGoalsRoute = createRoute({
    method: 'get',
    path: '/api/goals',
    summary: 'Read the goals',
    responses: {
      200: okResponse(output.setGoal, 'The goals of today and all goals.'),
      ...commonErrors,
    },
  });
  app.openapi(getGoalsRoute, c => runApi(c, () => crumb.getGoals()));

  const setDayRoute = createRoute({
    method: 'put',
    path: '/api/days/{food_day}',
    summary: 'Set the status of a food day',
    middleware: [writeGuard, jsonBodyGuard],
    request: {params: dayParam, body: jsonBody(body.setDay)},
    responses: {
      200: okResponse(output.setDay, 'The day.'),
      ...writeErrors,
    },
  });
  app.openapi(setDayRoute, c => {
    const params = c.req.valid('param');
    const input = withRepeatKey(c, {
      ...c.req.valid('json'),
      food_day: params.food_day,
    });
    return runApi(c, () => crumb.setDay(input));
  });

  const getMetricsRoute = createRoute({
    method: 'get',
    path: '/api/metrics',
    summary: 'Read the metrics of a period',
    request: {query: api.query.metrics},
    responses: {
      200: okResponse(output.getMetrics, 'The metrics.'),
      ...commonErrors,
    },
  });
  app.openapi(getMetricsRoute, c =>
    runApi(c, () => crumb.getMetrics(c.req.valid('query'))),
  );

  const getSettingsRoute = createRoute({
    method: 'get',
    path: '/api/settings',
    summary: 'Read settings',
    responses: {
      200: okResponse(output.settings, 'The settings in effect.'),
      ...commonErrors,
    },
  });
  app.openapi(getSettingsRoute, c => runApi(c, () => crumb.getSettings()));

  const saveSettingsRoute = createRoute({
    method: 'put',
    path: '/api/settings',
    summary: 'Save settings',
    middleware: [writeGuard, jsonBodyGuard],
    request: {body: jsonBody(body.saveSettings)},
    responses: {
      200: okResponse(output.settings, 'The settings in effect.'),
      ...writeErrors,
    },
  });
  app.openapi(saveSettingsRoute, c =>
    runApi(c, () => crumb.saveSettings(c.req.valid('json'))),
  );

  const deleteItemRoute = createRoute({
    method: 'delete',
    path: '/api/items/{id}',
    summary: 'Delete an item',
    middleware: writeGuard,
    request: {params: itemIdParam, query: versionQuerySchema},
    responses: {
      200: okResponse(output.remove, 'The item is deleted.'),
      ...writeErrors,
    },
  });
  app.openapi(deleteItemRoute, c => {
    const input = withRepeatKey(c, {
      ...c.req.valid('query'),
      id: c.req.valid('param').id,
    });
    return runApi(c, () => crumb.deleteItem(input));
  });

  const restoreItemRoute = createRoute({
    method: 'post',
    path: '/api/items/{id}/restore',
    summary: 'Restore a deleted item',
    middleware: writeGuard,
    request: {params: itemIdParam, query: versionQuerySchema},
    responses: {
      200: okResponse(output.remove, 'The item is restored.'),
      ...writeErrors,
    },
  });
  app.openapi(restoreItemRoute, c => {
    const input = withRepeatKey(c, {
      ...c.req.valid('query'),
      id: c.req.valid('param').id,
    });
    return runApi(c, () => crumb.restoreItem(input));
  });

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearer', {
    type: 'http',
    scheme: 'bearer',
  });
  const openApiDocumentSchema = z.object({
    openapi: z.string(),
    info: z.object({title: z.string(), version: z.string()}),
    paths: z.record(z.string(), z.unknown()),
  });
  const openApiRoute = createRoute({
    method: 'get',
    path: '/api/openapi.json',
    summary: 'Get the OpenAPI document',
    responses: {
      200: okResponse(openApiDocumentSchema, 'The OpenAPI document.'),
      ...commonErrors,
    },
  });
  app.openapi(openApiRoute, c =>
    c.json(
      app.getOpenAPIDocument({
        openapi: '3.0.0',
        info: {title: 'Crumb REST API', version: VERSION},
        security: [{bearer: []}],
      }),
      200,
    ),
  );
}
