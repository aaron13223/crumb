/** @fileoverview CrumbApp: one method for each tool and route. */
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
import type {GetMetricsInput, GetMetricsOutput} from '../../schemas/metrics.ts';
import type {Image, UpdateImageInput} from '../../schemas/images.ts';
import type {MenuItem, SaveMenuItemInput} from '../../schemas/restaurants.ts';
import type {
  SaveSettingsInput,
  SettingsOutput,
} from '../../schemas/settings.ts';
import type {ListSourcesOutput} from '../../schemas/sources.ts';
import type {Crumb} from '../contracts/crumb.ts';
import type {ImageRepeat, NewImage} from '../contracts/images.ts';
import {copyEntries} from './copy_entries.ts';
import type {CrumbDeps} from './flow_types.ts';
import {getMetrics} from './get_metrics.ts';
import {getGoals, setGoal} from './goals.ts';
import {fillImages} from './image_links.ts';
import {importLog} from './import_log.ts';
import {deleteItem, getItem, restoreItem} from './items.ts';
import {logFood} from './log_food.ts';
import {logWater} from './log_water.ts';
import {
  saveFood as saveFoodItem,
  saveMeal as saveMealItem,
  saveRecipe as saveRecipeItem,
} from './save_items.ts';
import {setDay} from './set_day.ts';
import {updateEntry} from './update_entry.ts';

/** The whole application, joining the finished core services. */
export class CrumbApp implements Crumb {
  private readonly deps: CrumbDeps;

  constructor(deps: CrumbDeps) {
    this.deps = deps;
  }

  searchFood(input: SearchFoodInput): SearchFoodOutput {
    return {
      ...this.deps.search.search(input),
      past_foods: this.deps.pastFoods.find(input),
    };
  }

  getItem(input: GetItemInput): GetItemOutput {
    return getItem(this.deps, input);
  }

  logFood(input: LogFoodInput): LogFoodOutput {
    return logFood(this.deps, input);
  }

  logWater(input: LogWaterInput): LogWaterOutput {
    return logWater(this.deps, input);
  }

  importLog(input: ImportLogInput): ImportLogOutput {
    return importLog(this.deps, input);
  }

  updateEntry(input: UpdateEntryInput): UpdateEntryOutput {
    return updateEntry(this.deps, input);
  }

  copyEntries(input: CopyEntriesInput): CopyEntriesOutput {
    return copyEntries(this.deps, input);
  }

  getLog(input: GetLogInput): GetLogOutput {
    const output = this.deps.history.read(input);
    return {...output, entries: fillImages(this.deps, output.entries)};
  }

  saveFood(input: SaveFoodInput): OwnFood {
    return saveFoodItem(this.deps, input);
  }

  saveRecipe(input: SaveRecipeInput): SaveRecipeOutput {
    return saveRecipeItem(this.deps, input);
  }

  saveMeal(input: SaveMealInput): SavedMeal {
    return saveMealItem(this.deps, input);
  }

  saveMenuItem(input: SaveMenuItemInput): MenuItem {
    return this.deps.restaurants.saveMenuItem(input, this.deps.rules.today());
  }

  setGoal(input: SetGoalInput): SetGoalOutput {
    return setGoal(this.deps, input);
  }

  getGoals(): SetGoalOutput {
    return getGoals(this.deps);
  }

  setDay(input: SetDayInput): SetDayOutput {
    return setDay(this.deps, input);
  }

  getMetrics(input: GetMetricsInput): GetMetricsOutput {
    return getMetrics(this.deps, input);
  }

  getSettings(): SettingsOutput {
    return {...this.deps.settings.read(), ...this.deps.serverSettings};
  }

  saveSettings(input: SaveSettingsInput): SettingsOutput {
    return {...this.deps.settings.save(input), ...this.deps.serverSettings};
  }

  deleteItem(input: DeleteItemInput): RemoveOutput {
    return deleteItem(this.deps, input);
  }

  restoreItem(input: RestoreItemInput): RemoveOutput {
    return restoreItem(this.deps, input);
  }

  listSources(): ListSourcesOutput {
    return this.deps.sources.list();
  }

  addImage(image: NewImage, repeat?: ImageRepeat): Image {
    return this.deps.atomic(() => {
      const answer = this.deps.repeatKeys.run(
        'add_image',
        repeat?.repeat_key,
        {content_hash: repeat?.content_hash},
        () => this.deps.images.add(image),
      );
      return answer.id === image.id ? answer : this.storedImage(answer.id);
    });
  }

  repeatImage(repeat: ImageRepeat): Image | null {
    return this.deps.atomic(() => {
      // An action that gives null is not final, so a new key is not stored.
      const answer = this.deps.repeatKeys.run<Image | null>(
        'add_image',
        repeat.repeat_key,
        {content_hash: repeat.content_hash},
        () => null,
        image => image !== null,
      );
      return answer === null ? null : this.storedImage(answer.id);
    });
  }

  getImage(id: string): Image {
    return this.deps.images.get(id);
  }

  updateImage(input: UpdateImageInput): Image {
    return this.deps.images.setCaption(input.id, input.caption);
  }

  expiredImages(now: Date): string[] {
    return this.deps.images.expired(now);
  }

  purgeImages(ids: readonly string[]): void {
    this.deps.images.purge(ids);
  }

  imageIds(): string[] {
    return this.deps.images.ids();
  }

  /**
   * The present row for a repeated upload. The client can now link it, so the
   * cleanup must give it 24 hours again.
   */
  private storedImage(id: string): Image {
    this.deps.images.keep(id);
    return this.deps.images.get(id);
  }
}
