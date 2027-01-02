/** @fileoverview Services for own foods, recipes, saved meals and menus. */
import type {OwnFood, SaveFoodInput} from '../../schemas/foods.ts';
import type {LogChanges} from '../../schemas/log.ts';
import type {
  Ingredient,
  NutritionSum,
  Recipe,
  SavedMeal,
  SaveMealInput,
  SaveRecipeInput,
  SaveRecipeOutput,
  Scale,
} from '../../schemas/recipes.ts';
import type {
  MenuFile,
  MenuItem,
  SaveMenuItemInput,
} from '../../schemas/restaurants.ts';
import type {FoodProvider} from './food_lookup.ts';

/** Which items of a kind to list. */
export interface ListQuery {
  readonly text?: string;
  readonly sort?: 'name' | 'newest' | 'last_eaten' | 'most_eaten';
  readonly tag?: string;
  readonly include_deleted: boolean;
  readonly limit: number;
  readonly offset: number;
}

/** One page of a list. */
export interface Page<T> {
  readonly items: T[];
  /** Number of matches before limit and offset. */
  readonly total: number;
}

/** Actions that each kind of saved item has. */
export interface ItemStore<T> {
  /** Also returns a deleted item. Throws `not_found`. */
  view(id: string): T;
  list(query: ListQuery): Page<T>;
  /**
   * Marks the item and adds 1 to its version. Returns false when it was already
   * deleted, also with an old `version`. Throws `version_conflict`. Menu items
   * have no version.
   */
  remove(id: string, version?: number): boolean;
  /** Returns false when it was not deleted. The same rules as `remove`. */
  restore(id: string, version?: number): boolean;
}

/** Own foods. Kind `own`. */
export interface FoodService extends ItemStore<OwnFood>, FoodProvider {
  save(input: SaveFoodInput): OwnFood;
}

/** What one log of a recipe is made of. */
export interface RecipeLogRequest {
  readonly id: string;
  readonly servings?: number;
  /** Cooked grams. */
  readonly grams?: number;
  readonly changes?: LogChanges;
}

/** Values of one log entry that is made from a recipe. */
export interface RecipeLogResult {
  readonly name: string;
  readonly grams: number | null;
  /** True if a line, after the changes, is an estimate. */
  readonly estimate: boolean;
  readonly nutrition: NutritionSum;
}

/** Recipes. Kind `recipe`. As a food, a recipe has the basis per_serving. */
export interface RecipeService extends ItemStore<Recipe>, FoodProvider {
  save(input: SaveRecipeInput): SaveRecipeOutput;
  /** A scaled view. Nothing is written. Times are not scaled. */
  scale(id: string, scale: Scale): Recipe;
  /** Throws `yield_required` when servings or cooked weight is missing. */
  forLog(request: RecipeLogRequest): RecipeLogResult;
}

/** Saved meals. Kind `meal`. */
export interface SavedMealService extends ItemStore<SavedMeal>, FoodProvider {
  save(input: SaveMealInput): SavedMeal;
  /** The lines to log, one entry each, times `factor` (default 1). */
  forLog(id: string, changes?: LogChanges, factor?: number): Ingredient[];
}

/** Restaurant menus. Kind `menu`. IDs are `menu:<restaurant>/<item>`. */
export interface RestaurantService extends ItemStore<MenuItem>, FoodProvider {
  /** `today` (YYYY-MM-DD) is the check date of a size with no source. */
  saveMenuItem(input: SaveMenuItemInput, today: string): MenuItem;
  /** All or nothing. */
  importMenu(file: MenuFile, today: string): MenuItem[];
}
