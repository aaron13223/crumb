/** @fileoverview The whole application: one method for each tool and route. */
import type {
  OwnFood,
  SaveFoodInput,
  SearchFoodInput,
  SearchFoodOutput,
} from '../../schemas/foods.ts';
import type {
  ImportLogInput,
  ImportLogOutput,
} from '../../schemas/import_log.ts';
import type {GetMetricsInput, GetMetricsOutput} from '../../schemas/metrics.ts';
import type {ImageRepeat, NewImage} from './images.ts';
import type {Image, UpdateImageInput} from '../../schemas/images.ts';
import type {
  DeleteItemInput,
  GetItemInput,
  GetItemOutput,
  RemoveOutput,
  RestoreItemInput,
} from '../../schemas/items.ts';
import type {
  CopyEntriesInput,
  CopyEntriesOutput,
  GetLogInput,
  GetLogOutput,
  LogFoodInput,
  LogFoodOutput,
  LogWaterInput,
  LogWaterOutput,
  SetDayInput,
  SetDayOutput,
  SetGoalInput,
  SetGoalOutput,
  UpdateEntryInput,
  UpdateEntryOutput,
} from '../../schemas/log.ts';
import type {
  SavedMeal,
  SaveMealInput,
  SaveRecipeInput,
  SaveRecipeOutput,
} from '../../schemas/recipes.ts';
import type {MenuItem, SaveMenuItemInput} from '../../schemas/restaurants.ts';
import type {
  SaveSettingsInput,
  SettingsOutput,
} from '../../schemas/settings.ts';
import type {ListSourcesOutput} from '../../schemas/sources.ts';

/**
 * REST and MCP call only this. Input is already parsed by its Zod schema, so
 * defaults are filled. Methods throw `CrumbError` for a call that the client
 * can correct.
 */
export interface Crumb {
  searchFood(input: SearchFoodInput): SearchFoodOutput;
  getItem(input: GetItemInput): GetItemOutput;
  logFood(input: LogFoodInput): LogFoodOutput;
  logWater(input: LogWaterInput): LogWaterOutput;
  importLog(input: ImportLogInput): ImportLogOutput;
  updateEntry(input: UpdateEntryInput): UpdateEntryOutput;
  copyEntries(input: CopyEntriesInput): CopyEntriesOutput;
  getLog(input: GetLogInput): GetLogOutput;
  saveFood(input: SaveFoodInput): OwnFood;
  saveRecipe(input: SaveRecipeInput): SaveRecipeOutput;
  saveMeal(input: SaveMealInput): SavedMeal;
  saveMenuItem(input: SaveMenuItemInput): MenuItem;
  setGoal(input: SetGoalInput): SetGoalOutput;
  getGoals(): SetGoalOutput;
  setDay(input: SetDayInput): SetDayOutput;
  getMetrics(input: GetMetricsInput): GetMetricsOutput;
  getSettings(): SettingsOutput;
  saveSettings(input: SaveSettingsInput): SettingsOutput;
  deleteItem(input: DeleteItemInput): RemoveOutput;
  restoreItem(input: RestoreItemInput): RemoveOutput;
  listSources(): ListSourcesOutput;
  /**
   * With a used repeat key it adds no row, and gives the present row of the
   * first upload. Its ID is then not `image.id`.
   */
  addImage(image: NewImage, repeat?: ImageRepeat): Image;
  /** The image of an earlier upload with this key, or null for a new key. */
  repeatImage(repeat: ImageRepeat): Image | null;
  getImage(id: string): Image;
  updateImage(input: UpdateImageInput): Image;
  expiredImages(now: Date): string[];
  purgeImages(ids: readonly string[]): void;
  imageIds(): string[];
}
