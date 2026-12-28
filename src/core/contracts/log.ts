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
  readonly meal: Meal;
}

/** The rules of "Food day, time and meal" in the plan. */
export interface DayRules {
  /** Calendar date of now, in the timezone setting. */
  today(): string;
  resolveDay(input: WhenInput): ResolvedDay;
  /** Throws `meal_required` when there is no time and no meal. */
  resolve(input: WhenInput): ResolvedWhen;
  /**
   * Moves an entry to another food day and keeps its local clock time. It
   * returns null when the new time is later than now.
   */
  moveTime(eatenAt: string, fromDay: string, toDay: string): string | null;
}

/** A finished entry, ready to be written. */
export interface NewLogEntry {
  readonly food_day: string;
  readonly eaten_at: string | null;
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
  readonly eaten_at: string | null;
  /** For a full day copy: gives the new time for each old time. */
  readonly move_time?: (eatenAt: string) => string | null;
}

/** The food log. */
export interface LogService {
  /** Writes all entries or none. */
  add(entries: readonly NewLogEntry[]): LogEntry[];
  /** Also returns a deleted entry. Throws `not_found`. */
  get(id: string): LogEntry;
  /** Throws `deleted` for a deleted entry. Does not scale. The caller does. */
  update(id: string, patch: LogEntryPatch): LogEntry;
  /** Copies stored values under new IDs. Skips deleted entries. */
  copy(request: CopyLogRequest): LogEntry[];
  remove(id: string): boolean;
  restore(id: string): boolean;
  /** Not deleted, by meal and then time. */
  day(foodDay: string): LogEntry[];
  /** Live entries of the same day and meal with the same name and amount. */
  findEqual(entry: NewLogEntry): LogEntry[];
}

/** Remembers answers for 24 hours, so that a repeated call is done once. */
export interface RepeatKeys {
  /**
   * Runs `action` in a transaction and stores its JSON answer. With the same
   * key and the same request it returns the stored answer. With the same key
   * and a different request it throws `repeat_conflict`. With no key it only
   * runs `action`.
   * An answer for which `isFinal` is false wrote nothing and is not stored, so
   * the client can send a corrected request with the same key.
   */
  run<T>(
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
  update(id: string, patch: Partial<NewWaterEntry>): WaterEntry;
  /** Copies the water of a day. */
  copyDay(
    fromDay: string,
    toDay: string,
    moveTime?: (eatenAt: string) => string | null,
  ): WaterEntry[];
  /** Copies one entry. */
  copy(id: string, toDay: string, eatenAt: string | null): WaterEntry;
  remove(id: string): boolean;
  restore(id: string): boolean;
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
