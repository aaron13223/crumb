/** @fileoverview Services for the food log, water, goals and history. */
import type {Meal, Nutrients} from '../../schemas/common.ts';
import type {
  Assumed,
  DaySummary,
  GetLogInput,
  GetLogOutput,
  Goal,
  LogEntry,
  WaterEntry,
} from '../../schemas/log.ts';

/** Day, time and meal as a client sent them. */
export interface WhenInput {
  readonly food_day?: string;
  readonly eaten_at?: string;
  readonly meal?: Meal;
}

/** Day and time after the fallback rules. */
export interface ResolvedDay {
  readonly food_day: string;
  readonly eaten_at: string | null;
  readonly assumed: Assumed;
}

/** Day, time and meal after the fallback rules. */
export interface ResolvedWhen extends ResolvedDay {
  readonly eaten_at: string;
  /** Present and true if `eaten_at` is the usual time of the meal. */
  readonly time_assumed?: boolean;
  readonly meal: Meal;
}

/** The time of a new or changed entry. */
export interface EntryTime {
  readonly eaten_at: string;
  /** True = `eaten_at` is a usual time. */
  readonly time_assumed: boolean;
}

/** The time that a source entry has. */
export interface StoredTime {
  readonly eaten_at: string | null;
  readonly time_assumed: boolean;
}

/** The rules of "Food day, time and meal" in the plan. */
export interface DayRules {
  /** Calendar date of now, in the timezone setting. */
  today(): string;
  resolveDay(input: WhenInput): ResolvedDay;
  /** Throws `meal_required` when there is no time and no meal. */
  resolve(input: WhenInput): ResolvedWhen;
  /**
   * The usual time of a meal on a food day. `null` = water. For today, it is
   * never later than now.
   */
  usualTime(foodDay: string, meal: Meal | null): string;
  /**
   * Moves an entry to another food day and keeps its local clock time. A time
   * that is later than now becomes now, but not on a day after today.
   */
  moveTime(eatenAt: string, fromDay: string, toDay: string): string;
}

/** A finished entry, ready to be written. */
export interface NewLogEntry {
  readonly food_day: string;
  readonly eaten_at: string | null;
  /** True = `eaten_at` is the usual time of the meal. Default: false. */
  readonly time_assumed?: boolean;
  readonly meal: Meal;
  readonly name: string;
  readonly amount: number | null;
  readonly unit: string | null;
  readonly grams: number | null;
  readonly nutrients: Nutrients;
  readonly food_key: string | null;
  readonly source: string;
  readonly exact_words: string | null;
  readonly flags: readonly string[];
  readonly logged_from?: string | null;
  readonly log_group?: string | null;
}

/** Fields of an entry that can change. Absent = stays the same. */
export type LogEntryPatch = Partial<
  Omit<NewLogEntry, 'logged_from' | 'log_group'>
>;

/** What to copy. See `copyEntriesInputSchema`. */
export interface CopyLogRequest {
  readonly entry_id?: string;
  readonly from_day?: string;
  readonly from_meal?: Meal;
  readonly to_day: string;
  readonly to_meal?: Meal;
  /** Gives the time of each copy. */
  readonly time_of: (source: StoredTime, toMeal: Meal) => EntryTime;
}

/** The food log. */
export interface LogService {
  /** Writes all entries or none. */
  add(entries: readonly NewLogEntry[]): LogEntry[];
  /** Also returns a deleted entry. Throws `not_found`. */
  get(id: string): LogEntry;
  /**
   * Throws `deleted` for a deleted entry, then `version_conflict` if `version`
   * is not the present one. Does not scale. The caller does. Keeps the old
   * state and adds 1 to the version, also if the patch is empty.
   */
  update(id: string, patch: LogEntryPatch, version?: number): LogEntry;
  /**
   * Writes the content of an old version as a new change, and returns the image
   * IDs of that version. Does not change the image links. Throws `not_found`,
   * then `deleted`, then `version_conflict`. Then throws `invalid_input` for the
   * present version and `not_found` for a version that does not exist.
   */
  goBack(id: string, toVersion: number, version?: number): readonly string[];
  /** Copies stored values under new IDs. Skips deleted entries. */
  copy(request: CopyLogRequest): LogEntry[];
  /**
   * Returns false when it was already deleted, also with an old `version`.
   * Throws `version_conflict`.
   */
  remove(id: string, version?: number): boolean;
  /** Returns false when it was not deleted. The same rules as `remove`. */
  restore(id: string, version?: number): boolean;
  /** Not deleted, by meal and then time. */
  day(foodDay: string): LogEntry[];
  /** Live entries of the same day and meal with the same name and amount. */
  findEqual(entry: NewLogEntry): LogEntry[];
}

/** The calls that can have a repeat key. */
export type RepeatCall =
  | 'log_food'
  | 'log_water'
  | 'update_entry'
  | 'copy_entries'
  | 'save_food'
  | 'save_recipe'
  | 'save_meal'
  | 'set_day'
  | 'delete_item'
  | 'restore_item'
  | 'add_image';

/** Remembers answers without a time limit, so a repeated call is done once. */
export interface RepeatKeys {
  /**
   * Runs `action` in a transaction and stores its JSON answer. With the same
   * key, call and request it returns the stored answer. With the same key and
   * a different call or request it throws `repeat_conflict`. With no key it
   * only runs `action`.
   * An answer for which `isFinal` is false wrote nothing and is not stored, so
   * the client can send a corrected request with the same key.
   */
  run<T>(
    call: RepeatCall,
    key: string | undefined,
    request: unknown,
    action: () => T,
    isFinal?: (answer: T) => boolean,
  ): T;
}

/** Fields of a new water entry. */
export interface NewWaterEntry {
  readonly food_day: string;
  readonly eaten_at: string | null;
  /** True = `eaten_at` is a usual time. Default: false. */
  readonly time_assumed?: boolean;
  readonly ml: number;
  readonly exact_words: string | null;
}

/** The water log. */
export interface WaterService {
  /** Millilitres of an amount. `glass` and `bottle` sizes are settings. */
  toMl(amount: number, unit: string): number;
  /** True for plain water only, not for tea, soda or coconut water. */
  isPlainWater(words: string): boolean;
  add(entry: NewWaterEntry): WaterEntry;
  get(id: string): WaterEntry;
  /** The same rules as `LogService.update`. */
  update(
    id: string,
    patch: Partial<NewWaterEntry>,
    version?: number,
  ): WaterEntry;
  /** The same rules as `LogService.goBack`. Water has no images. */
  goBack(id: string, toVersion: number, version?: number): readonly string[];
  /** Copies the water of a day. */
  copyDay(
    fromDay: string,
    toDay: string,
    timeOf: (source: StoredTime) => EntryTime,
  ): WaterEntry[];
  /** Copies one entry. */
  copy(id: string, toDay: string, time: EntryTime): WaterEntry;
  /** The same rules as `LogService.remove`. */
  remove(id: string, version?: number): boolean;
  /** The same rules as `LogService.restore`. */
  restore(id: string, version?: number): boolean;
  day(foodDay: string): WaterEntry[];
  /** null when no water is logged. */
  total(foodDay: string): number | null;
}

/** Goals with start dates. */
export interface GoalService {
  /** Same metric and start date replaces the goal. */
  set(goals: readonly Goal[]): void;
  /** The newest goal of each metric that started on or before the day. */
  forDay(foodDay: string): Goal[];
  /** Every stored goal, by metric and start date. */
  list(): Goal[];
}

/** Reads days, ranges and averages. */
export interface HistoryService {
  day(foodDay: string): DaySummary;
  read(input: GetLogInput): GetLogOutput;
}
