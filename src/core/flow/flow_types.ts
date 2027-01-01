/** @fileoverview The finished services that the flow methods join. */
import type {SettingsOutput} from '../../schemas/settings.ts';
import type {SourceService} from '../contracts/catalog.ts';
import type {DayStatusService} from '../contracts/days.ts';
import type {MetricsService} from '../contracts/metrics.ts';
import type {ImageService} from '../contracts/images.ts';
import type {ImportIds} from '../contracts/import_log.ts';
import type {SettingsService} from '../contracts/settings.ts';
import type {
  FoodLookup,
  LearnedNames,
  PastFoods,
  PortionService,
  SearchService,
} from '../contracts/food_lookup.ts';
import type {
  FoodService,
  RecipeService,
  RestaurantService,
  SavedMealService,
} from '../contracts/items.ts';
import type {
  DayRules,
  GoalService,
  HistoryService,
  LogService,
  RepeatKeys,
  WaterService,
} from '../contracts/log.ts';

/** Every service that a flow method can call. */
export interface CrumbDeps {
  readonly rules: DayRules;
  readonly search: SearchService;
  /** Finds foods in the log itself. */
  readonly pastFoods: PastFoods;
  readonly foods: FoodService;
  readonly recipes: RecipeService;
  readonly meals: SavedMealService;
  readonly restaurants: RestaurantService;
  readonly lookup: FoodLookup;
  readonly portions: PortionService;
  readonly learned: LearnedNames;
  readonly log: LogService;
  readonly water: WaterService;
  readonly repeatKeys: RepeatKeys;
  readonly goals: GoalService;
  readonly history: HistoryService;
  /** The status of food days. */
  readonly days: DayStatusService;
  readonly metrics: MetricsService;
  readonly sources: SourceService;
  readonly settings: SettingsService;
  /** The settings of the server that a settings answer shows. */
  readonly serverSettings: Pick<
    SettingsOutput,
    'time_zone' | 'glass_ml' | 'bottle_ml'
  >;
  /** Finds and records imported entry IDs. */
  readonly importIds: ImportIds;
  /** Image rows and links. */
  readonly images: ImageService;
  /**
   * Runs all writes in one transaction of main.db.
   * This also works inside another transaction.
   */
  readonly atomic: <T>(action: () => T) => T;
}
