/** @fileoverview The MCP tools, their schemas and the Crumb method each calls. */
import type {StandardSchemaWithJSON} from '@modelcontextprotocol/server';
import {z} from 'zod';
import type {Crumb} from '../core/contracts/crumb.ts';
import {
  ownFoodSchema,
  saveFoodInputSchema,
  searchFoodInputSchema,
  searchFoodOutputSchema,
} from '../schemas/foods.ts';
import {
  deleteItemInputSchema,
  getItemInputSchema,
  getItemOutputSchema,
  removeOutputSchema,
  restoreItemInputSchema,
} from '../schemas/items.ts';
import {
  copyEntriesInputSchema,
  copyEntriesOutputSchema,
  getLogInputSchema,
  getLogOutputSchema,
  logFoodInputSchema,
  logFoodOutputSchema,
  logWaterInputSchema,
  logWaterOutputSchema,
  setDayInputSchema,
  setDayOutputSchema,
  setGoalInputSchema,
  setGoalOutputSchema,
  updateEntryInputSchema,
  updateEntryOutputSchema,
} from '../schemas/log.ts';
import {
  getMetricsInputSchema,
  getMetricsOutputSchema,
} from '../schemas/metrics.ts';
import {
  saveMealInputSchema,
  savedMealSchema,
  saveRecipeInputSchema,
  saveRecipeOutputSchema,
} from '../schemas/recipes.ts';
import {
  menuItemSchema,
  saveMenuItemInputSchema,
} from '../schemas/restaurants.ts';
import {
  saveSettingsInputSchema,
  settingsOutputSchema,
} from '../schemas/settings.ts';
import {listSourcesOutputSchema} from '../schemas/sources.ts';
import {strictSchema} from './strict_schema.ts';

/** The four MCP tool hints, always all set. */
export interface ToolHints {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

/** One MCP tool: metadata, schemas and the Crumb method it calls. */
export interface ToolDefinition {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: StandardSchemaWithJSON;
  readonly outputSchema: StandardSchemaWithJSON;
  readonly annotations: ToolHints;
  readonly invoke: (crumb: Crumb, input: never) => unknown;
}

interface ToolSpec<I extends z.ZodType, O extends z.ZodType> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: I;
  readonly outputSchema: O;
  readonly annotations: ToolHints;
  readonly invoke: (crumb: Crumb, input: z.infer<I>) => z.infer<O>;
}

function defineTool<I extends z.ZodType, O extends z.ZodType>(
  spec: ToolSpec<I, O>,
): ToolDefinition {
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    inputSchema: spec.inputSchema,
    outputSchema: spec.outputSchema,
    annotations: spec.annotations,
    invoke: (crumb, input) => spec.invoke(crumb, input as z.infer<I>),
  };
}

/** The tool table. Each tool calls exactly one Crumb method. */
export const TOOLS: readonly ToolDefinition[] = [
  defineTool({
    name: 'search_food',
    title: 'Search food',
    description:
      'Find foods in the catalog, own foods, recipes, saved meals and menus. ' +
      'Send the food words, and the amount and unit in their own fields. ' +
      'If sure is true, log the first food_key with log_food. If not, choose the candidate that the user ate. ' +
      'If none is correct, correct the spelling or the name, and search again, at most three times. Do not log a different food. ' +
      'If varieties have almost equal kcal, log the plainest one and name it. Ask the user only if you cannot know the food. ' +
      'past_foods has matching foods of the log. If food_key is null there, use copy_entries with entry_id. ' +
      'Log plain water with log_water. A search does not write data.',
    inputSchema: strictSchema(searchFoodInputSchema),
    outputSchema: searchFoodOutputSchema,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.searchFood(input),
  }),
  defineTool({
    name: 'get_item',
    title: 'Get item',
    description:
      'Read one saved item by id, or list one kind. An id is entry:<id>, water:<id>, image:<id>, own:<id>, recipe:<id>, meal:<id> or menu:<restaurant>/<item>. ' +
      'To get a list, send list (own, recipe, meal or menu). You can also send text, include_deleted, limit and offset. ' +
      'For a recipe, scale with servings or factor shows a scaled view and saves nothing. ' +
      'The result has total and the items that agree with the request. ' +
      'Use get_log for day entries and averages. Use search_food when you know only words. To see deleted items, set include_deleted to true.',
    inputSchema: strictSchema(getItemInputSchema),
    outputSchema: getItemOutputSchema,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.getItem(input),
  }),
  defineTool({
    name: 'log_food',
    title: 'Log food',
    description:
      'Log 1 to 15 food items. Each item is words, a food_key, or a name with stated nutrients. Stated values win. ' +
      'If the user states only the kcal of a known food, send scale_to_kcal, not amount. ' +
      'If one item is not sure, Crumb writes nothing. Then choose a food_key, and send all items again. Send words, amount and unit with food_key, and Crumb learns the name. ' +
      'For a recipe or saved meal, changes can remove, set or add lines for this log only. get_item shows the line ids. ' +
      'Send food_day, eaten_at and meal if you know them. For a different day without a time, send meal. ' +
      'null means not known. Log water with log_water. Send the same repeat_key to retry.',
    inputSchema: strictSchema(logFoodInputSchema),
    outputSchema: logFoodOutputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.logFood(input),
  }),
  defineTool({
    name: 'log_water',
    title: 'Log water',
    description:
      'Log plain water only. Tea, soda, milk and other drinks are food. Log them with log_food. ' +
      'Send amount with the unit ml, l, glass or bottle. The settings give the size of a glass and a bottle. Send food_day or eaten_at if you know them. ' +
      'The answer shows the values that Crumb assumed. exact_words keeps the words of the user. The same repeat_key prevents a duplicate when you try again. ' +
      'The result has the water entry, the day total and the goal. ' +
      'To correct a water entry, use update_entry with its water:<id>. To read totals, use get_log.',
    inputSchema: strictSchema(logWaterInputSchema),
    outputSchema: logWaterOutputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.logWater(input),
  }),
  defineTool({
    name: 'update_entry',
    title: 'Update entry',
    description:
      'Correct or move one food entry (entry:<id>) or water entry (water:<id>). ' +
      'Only the fields that you send change. null removes a value and does not mean zero, but eaten_at null gives the usual time. ' +
      'To move an entry, send food_day, eaten_at or meal. A new time alone does not move the food day. ' +
      'A new amount changes the food nutrients in proportion. For water, send amount with unit. nutrients replaces only the values that you send. ' +
      'scale_to_kcal scales the amount and all nutrients. ' +
      'To replace the food, send food_key. Set learn to true to keep the name for those words. ' +
      'to_version goes back to an old version. ' +
      'To remove an entry, use delete_item. To find its id, use get_log.',
    inputSchema: strictSchema(updateEntryInputSchema),
    outputSchema: updateEntryOutputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.updateEntry(input),
  }),
  defineTool({
    name: 'copy_entries',
    title: 'Copy entries',
    description:
      'Copy one entry (entry_id), exact versions (entries), or a meal or day (from_day, optional from_meal). ' +
      'entries can name an old version. For a deleted entry, send the version before the delete. ' +
      'The default for to_day is today. You can also send to_meal or eaten_at. ' +
      'The copies keep the stored values and get new IDs. For a full day, include_water copies the water. Without to_meal, a copy keeps its meal. ' +
      'Send the same repeat_key when you try again, to prevent duplicates. ' +
      'To move an entry, use update_entry. To log a new food, use log_food. ' +
      'The result has the new entries, water and day summary.',
    inputSchema: strictSchema(copyEntriesInputSchema),
    outputSchema: copyEntriesOutputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.copyEntries(input),
  }),
  defineTool({
    name: 'get_log',
    title: 'Get log',
    description:
      'Read the food log for one day or a date range. The default for from is today. The default for to is the from date. ' +
      'The view entries lists entries. day shows daily totals. week and month show averages without today and incomplete days. ' +
      'You can filter entries by meal, food_key or text. Set include_deleted to true to see deleted entries. ' +
      'The result has entries, water, day summaries and averages. A filter does not change them. total.missing names missing values. ' +
      'If there are more entries, send next_cursor as cursor. For saved items, use get_item.',
    inputSchema: strictSchema(getLogInputSchema),
    outputSchema: getLogOutputSchema,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.getLog(input),
  }),
  defineTool({
    name: 'get_metrics',
    title: 'Get metrics',
    description:
      'Get means, trends, goal results and top foods of a period. The default is the last 7 finished days. ' +
      'Today and incomplete days do not count. A fast counts as 0. ' +
      'at_least is a true minimum. ' +
      'group_by gives means by day, week, month, weekday or meal. food gives the largest sources of one nutrient. ' +
      'Tell the user if too_few_days is true.',
    inputSchema: strictSchema(getMetricsInputSchema),
    outputSchema: getMetricsOutputSchema,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.getMetrics(input),
  }),
  defineTool({
    name: 'save_food',
    title: 'Save food',
    description:
      'Create an own food, or edit one if id is own:<id>. A new food must have a name. copy_from starts from an own food that exists. ' +
      'basis tells if the nutrients are per_100g or per_serving. serving_grams and serving_weights give the weights of units. ' +
      'null means not known. It does not mean 0. aliases, brand, estimate, source_url and source_note are optional. ' +
      'The result is the saved food with its food_key. ' +
      'Read the food with get_item before you edit it. To remove it, use delete_item. For a dish that you make from foods, use save_recipe.',
    inputSchema: strictSchema(saveFoodInputSchema),
    outputSchema: ownFoodSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.saveFood(input),
  }),
  defineTool({
    name: 'save_recipe',
    title: 'Save recipe',
    description:
      'Create a recipe. To edit one, send id recipe:<id> and the version that you read. Crumb refuses an old version. ' +
      'A new recipe must have a name and one ingredient. An ingredient has a food_key or a name, and amount, unit, grams and state (raw or cooked). Its nutrients replace the values of the food. ' +
      'For an edit, send the full list in the new order. Send the line id to keep a line. ' +
      'You can also send steps, times, servings, cooked_grams, tags, notes, source_url, links and import_key. An ingredient can have a group. ' +
      'copy_from makes a copy, and scale changes its size. refresh_nutrients gets new values. To log the recipe, it must have servings or cooked_grams.',
    inputSchema: strictSchema(saveRecipeInputSchema),
    outputSchema: saveRecipeOutputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.saveRecipe(input),
  }),
  defineTool({
    name: 'save_meal',
    title: 'Save meal',
    description:
      'Create a saved meal. To edit one, send id meal:<id> and the version that you read. ' +
      'A saved meal is a list of foods with amounts. It has no steps and no cooked weight. ' +
      'items have the same fields as recipe ingredients. For an edit, send the full list. ' +
      'copy_from copies a saved meal. When you log meal:<id> with log_food, each food becomes one entry. Thus you can correct each food alone. ' +
      'For a cooked dish with steps, use save_recipe. Read the version with get_item before you edit.',
    inputSchema: strictSchema(saveMealInputSchema),
    outputSchema: savedMealSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.saveMeal(input),
  }),
  defineTool({
    name: 'save_menu_item',
    title: 'Save menu item',
    description:
      'Create or update one restaurant menu item and its sizes. ' +
      'Send restaurant (slug, name, aliases) and the item name. slug, category and allergens are optional. The default slug comes from the name. ' +
      'Each size has a label, nutrients for one printed serving, and a source. is_default, grams, ml and price_inr are optional. Only one size can be the default. ' +
      'If you send the same slugs again, Crumb updates the item and the sizes that you send. The other sizes stay. ' +
      'A size without a source is an estimate. An estimate is never sure. A slug never changes. ' +
      'Use this tool for one item, not for a full menu.',
    inputSchema: strictSchema(saveMenuItemInputSchema),
    outputSchema: menuItemSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.saveMenuItem(input),
  }),
  defineTool({
    name: 'set_goal',
    title: 'Set goal',
    description:
      'Set or read the daily goals. An empty call reads them. ' +
      'Each goal has a metric, a kind (target, minimum, maximum or range), an amount and a start_date. For a range, amount is the minimum and amount_max is the maximum. ' +
      'The default start_date is today. To stop a goal, send amount null. ' +
      'A goal with the same metric and start_date replaces the earlier goal. A day uses the newest goal that started on or before it. Thus old days do not change. ' +
      'The result shows the goals of today and all dated goals. For goal results, use get_metrics.',
    inputSchema: strictSchema(setGoalInputSchema),
    outputSchema: setGoalOutputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.setGoal(input),
  }),
  defineTool({
    name: 'set_day',
    title: 'Set day',
    description:
      'Set or clear the status of a food day. Set it only if the user states it. ' +
      'complete: all food is in the log. incomplete: averages leave the day out. ' +
      'fast: no food that day. fast is only for a day without food, complete only for a day with food. ' +
      'status_version of a day is the version to send.',
    inputSchema: strictSchema(setDayInputSchema),
    outputSchema: setDayOutputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.setDay(input),
  }),
  defineTool({
    name: 'save_settings',
    title: 'Save settings',
    description:
      'Change the meal times and the start of the food day for new entries only. ' +
      'Crumb does not change old entries. An empty call shows the settings. ' +
      'Send meal_times, day_start, or both. The time zone and the size of a glass and a bottle are read only.',
    inputSchema: strictSchema(saveSettingsInputSchema),
    outputSchema: settingsOutputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.saveSettings(input),
  }),
  defineTool({
    name: 'delete_item',
    title: 'Delete item',
    description:
      'Delete one item by id: entry:<id>, water:<id>, image:<id>, own:<id>, recipe:<id>, meal:<id> or menu:<restaurant>/<item>. ' +
      'Search does not find a deleted item, but Crumb keeps it. restore_item brings it back with the same ID. Old log entries keep their values. ' +
      'A menu item becomes inactive. ' +
      'The result has id, name, deleted and changed. For an entry, it also has day. If you delete the item again, changed is false. ' +
      'To see deleted items, use get_item with include_deleted.',
    inputSchema: strictSchema(deleteItemInputSchema),
    outputSchema: removeOutputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.deleteItem(input),
  }),
  defineTool({
    name: 'restore_item',
    title: 'Restore item',
    description:
      'Bring back a deleted item by id: entry:<id>, water:<id>, image:<id>, own:<id>, recipe:<id>, meal:<id> or menu:<restaurant>/<item>. ' +
      'The item keeps its ID. A menu item becomes active again. ' +
      'The result has id, name, deleted (false) and changed. For an entry, it also has day. If the item was not deleted, changed is false. ' +
      'To see deleted items first, use get_item with include_deleted. This tool does not create new items.',
    inputSchema: strictSchema(restoreItemInputSchema),
    outputSchema: removeOutputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    invoke: (crumb, input) => crumb.restoreItem(input),
  }),
  defineTool({
    name: 'list_sources',
    title: 'List sources',
    description:
      'Read the license, version and priority of the food databases. Use it when the user asks where the food data comes from.',
    inputSchema: strictSchema(z.object({})),
    outputSchema: listSourcesOutputSchema,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    invoke: crumb => crumb.listSources(),
  }),
];
