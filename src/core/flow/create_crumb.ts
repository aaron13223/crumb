/** @fileoverview Builds the real services and connects them to CrumbApp. */
import type Database from 'better-sqlite3';
import type {CatalogStore} from '../contracts/catalog.ts';
import type {Crumb} from '../contracts/crumb.ts';
import type {PortionService, Synonyms} from '../contracts/food_lookup.ts';
import type {Clock, Settings} from '../contracts/platform.ts';
import {ClockDayRules} from '../day/day_rules.ts';
import {SqliteDayStatusService} from '../days/day_status_service.ts';
import {SqliteFoodService} from '../foods/food_service.ts';
import {SqliteGoalService} from '../goals/goal_service.ts';
import {SqliteHistoryService} from '../history/history_service.ts';
import {SqliteImageService} from '../images/image_service.ts';
import {SqliteImportIds} from '../log/import_ids.ts';
import {SqliteLogService} from '../log/log_service.ts';
import {SqliteRepeatKeys} from '../log/repeat_keys.ts';
import {SqliteSavedMealService} from '../meals/saved_meal_service.ts';
import {SqliteMetricsService} from '../metrics/metrics_service.ts';
import {
  RulePortionService,
  loadPortionRules,
} from '../portions/portion_service.ts';
import {YamlSynonyms} from '../portions/synonyms.ts';
import {SqliteRecipeService} from '../recipes/recipe_service.ts';
import {SqliteRestaurantService} from '../restaurants/restaurant_service.ts';
import {CatalogProvider} from '../search/catalog_provider.ts';
import {SqliteEatenBefore} from '../search/eaten_before.ts';
import {SqliteLearnedNames} from '../search/learned_names.ts';
import {SqlitePastFoods} from '../search/past_foods.ts';
import {SqliteReplacements} from '../search/replacements.ts';
import {FoodSearchService} from '../search/search_service.ts';
import {CatalogSourceService} from '../sources/source_service.ts';
import {SqliteSettingsService} from '../settings/settings_service.ts';
import {SqliteWaterService} from '../water/water_service.ts';
import {CrumbApp} from './crumb_app.ts';
import type {CrumbDeps} from './flow_types.ts';
import {ProviderFoodLookup} from './food_lookup.ts';

// Both YAML services are immutable after construction, so one copy per process is enough.
let cachedPortions: PortionService | null = null;
let cachedSynonyms: Synonyms | null = null;

function portionService(): PortionService {
  cachedPortions ??= new RulePortionService(loadPortionRules());
  return cachedPortions;
}

function synonymsService(): Synonyms {
  cachedSynonyms ??= YamlSynonyms.load();
  return cachedSynonyms;
}

/** The open databases and settings that make one Crumb instance. */
export interface CreateCrumbOptions {
  readonly main: Database.Database;
  readonly restaurants: Database.Database;
  readonly catalog: CatalogStore;
  readonly settings: Settings;
  readonly clock: Clock;
}

/** Wires the real services and returns the whole application. */
export function createCrumb(options: CreateCrumbOptions): Crumb {
  const {main, restaurants, catalog, settings, clock} = options;
  const userSettings = new SqliteSettingsService(main, clock);
  const rules = new ClockDayRules(clock, settings.timezone, userSettings);
  const portions = portionService();
  const synonyms = synonymsService();
  const lookup = new ProviderFoodLookup();
  const learned = new SqliteLearnedNames(main, clock);
  const eatenBefore = new SqliteEatenBefore(main);
  const replacements = new SqliteReplacements(main, catalog);
  const foods = new SqliteFoodService(main, clock, {
    foods: lookup,
    replacements,
  });
  const recipes = new SqliteRecipeService({
    db: main,
    clock,
    foods: lookup,
    portions,
    replacements,
  });
  const meals = new SqliteSavedMealService({
    db: main,
    clock,
    foods: lookup,
    portions,
  });
  const restaurantService = new SqliteRestaurantService(restaurants);
  const catalogProvider = new CatalogProvider(catalog);
  lookup.add(foods);
  lookup.add(recipes);
  lookup.add(meals);
  lookup.add(restaurantService);
  lookup.add(catalogProvider);
  const search = new FoodSearchService({
    providers: [foods, recipes, meals, restaurantService, catalogProvider],
    portions,
    synonyms,
    learned,
    eatenBefore,
    replacements,
  });
  const log = new SqliteLogService(main, clock);
  const water = new SqliteWaterService(main, clock, settings);
  const repeatKeys = new SqliteRepeatKeys(main, clock);
  const goals = new SqliteGoalService(main);
  const days = new SqliteDayStatusService({db: main, clock, rules});
  const history = new SqliteHistoryService({db: main, goals, rules, days});
  const metrics = new SqliteMetricsService({db: main, goals, rules, days});
  const importIds = new SqliteImportIds(main, clock);
  const images = new SqliteImageService(main, clock);
  const deps: CrumbDeps = {
    rules,
    search,
    pastFoods: new SqlitePastFoods({
      db: main,
      foods: lookup,
      portions,
      synonyms,
      replacements,
    }),
    foods,
    recipes,
    meals,
    restaurants: restaurantService,
    lookup,
    portions,
    learned,
    log,
    water,
    repeatKeys,
    goals,
    history,
    days,
    metrics,
    sources: new CatalogSourceService(catalog),
    settings: userSettings,
    serverSettings: {
      time_zone: settings.timezone,
      glass_ml: settings.glassMl,
      bottle_ml: settings.bottleMl,
    },
    importIds,
    images,
    atomic: action => main.transaction(action)(),
  };
  return new CrumbApp(deps);
}
