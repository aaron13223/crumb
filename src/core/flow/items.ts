/** @fileoverview `getItem`, `deleteItem` and `restoreItem` over every kind. */
import type {
  DeleteItemInput,
  GetItemInput,
  GetItemOutput,
  RemoveOutput,
  RestoreItemInput,
} from '../../schemas/items.ts';
import {isCatalogKey} from '../../schemas/common.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {ListQuery} from '../contracts/items.ts';
import type {CrumbDeps} from './flow_types.ts';
import {fillImageItem, fillImages} from './image_links.ts';

function kindOfId(id: string): string {
  const colon = id.indexOf(':');
  return colon < 0 ? '' : id.slice(0, colon);
}

function notFound(id: string, label: string): CrumbError {
  return new CrumbError('not_found', `${label} ${id} was not found.`);
}

function listQuery(input: GetItemInput): ListQuery {
  return {
    ...(input.text === undefined ? {} : {text: input.text}),
    ...(input.sort === undefined ? {} : {sort: input.sort}),
    ...(input.tag === undefined ? {} : {tag: input.tag}),
    include_deleted: input.include_deleted ?? false,
    limit: input.limit ?? 25,
    offset: input.offset ?? 0,
  };
}

function getById(
  deps: CrumbDeps,
  id: string,
  input: GetItemInput,
): GetItemOutput {
  if (input.sort !== undefined || input.tag !== undefined) {
    throw new CrumbError(
      'invalid_input',
      'sort and tag work only with a list. Remove them from a call with an ID.',
    );
  }
  const kind = kindOfId(id);
  if (input.scale !== undefined && kind !== 'recipe') {
    throw new CrumbError(
      'invalid_input',
      'scale only works with a recipe ID. Remove scale or use a recipe.',
    );
  }
  if (isCatalogKey(id)) {
    const food = deps.lookup.get(id);
    if (food === null) throw notFound(id, 'Food');
    return {food, total: 1};
  }
  if (kind === 'own') {
    return {own_foods: [deps.foods.view(id)], total: 1};
  }
  if (kind === 'recipe') {
    const recipe =
      input.scale === undefined
        ? deps.recipes.view(id)
        : deps.recipes.scale(id, input.scale);
    return {recipes: [recipe], total: 1};
  }
  if (kind === 'meal') {
    return {saved_meals: [deps.meals.view(id)], total: 1};
  }
  if (kind === 'menu') {
    return {menu_items: [deps.restaurants.view(id)], total: 1};
  }
  if (kind === 'entry') {
    return {entry: deps.log.get(id), total: 1};
  }
  if (kind === 'water') {
    return {water: deps.water.get(id), total: 1};
  }
  if (kind === 'image') {
    return {image: deps.images.get(id), total: 1};
  }
  throw new CrumbError('not_found', `Item ${id} was not found.`);
}

function getList(deps: CrumbDeps, input: GetItemInput): GetItemOutput {
  if (input.scale !== undefined) {
    throw new CrumbError(
      'invalid_input',
      'scale only works with a recipe ID, not a list.',
    );
  }
  if (input.tag !== undefined && input.list !== 'recipe') {
    throw new CrumbError(
      'invalid_input',
      'tag works only with list recipe. Use list recipe or remove tag.',
    );
  }
  if (input.sort !== undefined && input.list === 'menu') {
    throw new CrumbError(
      'invalid_input',
      'sort does not work with list menu. Remove sort or use another list.',
    );
  }
  const query = listQuery(input);
  if (input.list === 'own') {
    const page = deps.foods.list(query);
    return {own_foods: page.items, total: page.total};
  }
  if (input.list === 'recipe') {
    const page = deps.recipes.list(query);
    return {recipes: page.items, total: page.total};
  }
  if (input.list === 'meal') {
    const page = deps.meals.list(query);
    return {saved_meals: page.items, total: page.total};
  }
  const page = deps.restaurants.list(query);
  return {menu_items: page.items, total: page.total};
}

function withItemImages(deps: CrumbDeps, output: GetItemOutput): GetItemOutput {
  if (output.own_foods !== undefined) {
    return {...output, own_foods: fillImages(deps, output.own_foods)};
  }
  if (output.recipes !== undefined) {
    return {...output, recipes: fillImages(deps, output.recipes)};
  }
  if (output.saved_meals !== undefined) {
    return {...output, saved_meals: fillImages(deps, output.saved_meals)};
  }
  if (output.entry !== undefined) {
    return {...output, entry: fillImageItem(deps, output.entry)};
  }
  return output;
}

/** Reads one item by the kind of its ID, or lists one kind. */
export function getItem(deps: CrumbDeps, input: GetItemInput): GetItemOutput {
  if (input.id !== undefined && input.list !== undefined) {
    throw new CrumbError(
      'invalid_input',
      'Give id or list, not both. Choose one item or one list.',
    );
  }
  if (input.id !== undefined)
    return withItemImages(deps, getById(deps, input.id, input));
  if (input.list === undefined) {
    throw new CrumbError('invalid_input', 'Give id or list.');
  }
  return withItemImages(deps, getList(deps, input));
}

function removeOrRestore(
  deps: CrumbDeps,
  id: string,
  deleteAfter: boolean,
): RemoveOutput {
  const kind = kindOfId(id);
  if (isCatalogKey(id)) {
    throw new CrumbError(
      'invalid_input',
      'Catalog foods are read-only. You cannot delete or restore them.',
    );
  }
  if (kind === 'entry') {
    const entry = deps.log.get(id);
    const changed = deleteAfter ? deps.log.remove(id) : deps.log.restore(id);
    return {
      id,
      deleted: deleteAfter,
      changed,
      name: entry.name,
      day: deps.history.day(entry.food_day),
    };
  }
  if (kind === 'water') {
    const water = deps.water.get(id);
    const changed = deleteAfter
      ? deps.water.remove(id)
      : deps.water.restore(id);
    return {
      id,
      deleted: deleteAfter,
      changed,
      name: 'Water',
      day: deps.history.day(water.food_day),
    };
  }
  if (kind === 'image') {
    const image = deps.images.get(id);
    const changed = deleteAfter
      ? deps.images.remove(id)
      : deps.images.restore(id);
    return {
      id,
      deleted: deleteAfter,
      changed,
      name: image.caption ?? 'Image',
      day: null,
    };
  }
  if (kind === 'own') {
    const item = deps.foods.view(id);
    const changed = deleteAfter
      ? deps.foods.remove(id)
      : deps.foods.restore(id);
    return {id, deleted: deleteAfter, changed, name: item.name, day: null};
  }
  if (kind === 'recipe') {
    const item = deps.recipes.view(id);
    const changed = deleteAfter
      ? deps.recipes.remove(id)
      : deps.recipes.restore(id);
    return {id, deleted: deleteAfter, changed, name: item.name, day: null};
  }
  if (kind === 'meal') {
    const item = deps.meals.view(id);
    const changed = deleteAfter
      ? deps.meals.remove(id)
      : deps.meals.restore(id);
    return {id, deleted: deleteAfter, changed, name: item.name, day: null};
  }
  if (kind === 'menu') {
    const item = deps.restaurants.view(id);
    const changed = deleteAfter
      ? deps.restaurants.remove(id)
      : deps.restaurants.restore(id);
    return {id, deleted: deleteAfter, changed, name: item.name, day: null};
  }
  throw new CrumbError('invalid_input', `Item ID "${id}" is not a known kind.`);
}

/** Marks one item deleted and reports whether the state changed. */
export function deleteItem(
  deps: CrumbDeps,
  input: DeleteItemInput,
): RemoveOutput {
  return removeOrRestore(deps, input.id, true);
}

/** Restores one deleted item and reports whether the state changed. */
export function restoreItem(
  deps: CrumbDeps,
  input: RestoreItemInput,
): RemoveOutput {
  return removeOrRestore(deps, input.id, false);
}
