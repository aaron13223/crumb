/** @fileoverview Fallback rules for the food day, the time and the meal. */
import type {Meal} from '../../schemas/common.ts';
import type {MealStart, UserSettings} from '../../schemas/settings.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {
  DayRules,
  ResolvedDay,
  ResolvedWhen,
  WhenInput,
} from '../contracts/log.ts';
import type {Clock} from '../contracts/platform.ts';
import {DEFAULT_USER_SETTINGS} from '../contracts/settings.ts';
import type {SettingsService} from '../contracts/settings.ts';
import {
  addDays,
  hasLocalTimes,
  isLocalIso,
  moveTime as moveEntryTime,
  resolveWallTime,
  toLocalIso,
} from './move_time.ts';

export {toLocalIso};

function foodDayFor(local: string, dayStart: string): string {
  const calendarDay = local.slice(0, 10);
  // Compare clock text, so daylight saving changes do not move the food day.
  return local.slice(11, 16) < dayStart
    ? addDays(calendarDay, -1)
    : calendarDay;
}

function mealForClock(clock: string, mealTimes: readonly MealStart[]): Meal {
  const starts =
    mealTimes.length === 0 ? DEFAULT_USER_SETTINGS.meal_times : mealTimes;
  const sorted = [...starts].sort((left, right) =>
    left.time.localeCompare(right.time),
  );
  // The last start continues past midnight until the first start.
  let meal = sorted[sorted.length - 1]?.meal ?? 'snack';
  for (const start of sorted) {
    if (start.time > clock) break;
    meal = start.meal;
  }
  return meal;
}

const WATER_CLOCK = '12:00';
const MINUTES_PER_DAY = 24 * 60;

function minutesOf(clock: string): number {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
}

/** Minutes from `from` forward to `to`, around the clock. */
function minutesAfter(from: string, to: string): number {
  return (minutesOf(to) - minutesOf(from) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
}

/**
 * The start of the meal whose period gives the usual time. There can be more
 * than one snack. Then it is the first snack between lunch and dinner. Without
 * one, it is the first snack of the food day.
 */
function usualStart(
  meal: Meal,
  starts: readonly MealStart[],
  dayStart: string,
): MealStart | undefined {
  const own = starts.filter(start => start.meal === meal);
  const first = (from: string, list: readonly MealStart[]) =>
    list.toSorted(
      (left, right) =>
        minutesAfter(from, left.time) - minutesAfter(from, right.time),
    )[0];
  if (meal !== 'snack') return own[0];
  const lunch = starts.find(start => start.meal === 'lunch');
  const dinner = starts.find(start => start.meal === 'dinner');
  if (lunch !== undefined && dinner !== undefined) {
    const limit = minutesAfter(lunch.time, dinner.time);
    const between = own.filter(
      start => minutesAfter(lunch.time, start.time) < limit,
    );
    if (between.length > 0) return first(lunch.time, between);
  }
  return first(dayStart, own);
}

/**
 * The usual clock time: the middle of the period of the meal. A period ends at
 * the next start or at the end of the food day. A meal that is not
 * in `meal_times` uses the default meal times. Water (`null`) has 12:00.
 */
function usualClock(meal: Meal | null, settings: UserSettings): string {
  if (meal === null) return WATER_CLOCK;
  let starts = settings.meal_times;
  if (!starts.some(start => start.meal === meal)) {
    starts = DEFAULT_USER_SETTINGS.meal_times;
  }
  const start = usualStart(meal, starts, settings.day_start);
  if (start === undefined) return WATER_CLOCK;
  // After the end of the food day, the time is the morning of that same day.
  const lengths = [...starts.map(other => other.time), settings.day_start]
    .map(end => minutesAfter(start.time, end))
    .filter(minutes => minutes > 0);
  const length = lengths.length === 0 ? MINUTES_PER_DAY : Math.min(...lengths);
  const middle =
    (minutesOf(start.time) + Math.floor(length / 2)) % MINUTES_PER_DAY;
  const hour = String(Math.floor(middle / 60)).padStart(2, '0');
  return `${hour}:${String(middle % 60).padStart(2, '0')}`;
}

/**
 * The given time, but not later than now. A food day after today keeps its
 * time. "Today" is the food day of now or its calendar date.
 */
function notLaterThanNow(
  time: string,
  foodDay: string,
  now: Date,
  localNow: string,
  dayStart: string,
): string {
  const isLaterDay =
    foodDay > foodDayFor(localNow, dayStart) &&
    foodDay !== localNow.slice(0, 10);
  return !isLaterDay && Date.parse(time) > now.getTime() ? localNow : time;
}

/** `DayRules` for one timezone. */
export class ClockDayRules implements DayRules {
  private readonly clock: Clock;
  private readonly timezone: string;
  private readonly settings: Pick<SettingsService, 'read'> | undefined;

  constructor(
    clock: Clock,
    timezone: string,
    settings?: Pick<SettingsService, 'read'>,
  ) {
    this.clock = clock;
    this.timezone = timezone;
    this.settings = settings;
  }

  private currentSettings(): UserSettings {
    return this.settings === undefined
      ? DEFAULT_USER_SETTINGS
      : this.settings.read();
  }

  today(): string {
    const settings = this.currentSettings();
    const now = toLocalIso(this.clock.now(), this.timezone);
    return foodDayFor(now, settings.day_start);
  }

  private resolveDayWith(
    input: WhenInput,
    settings: UserSettings,
  ): ResolvedDay {
    const now = toLocalIso(this.clock.now(), this.timezone);
    if (input.eaten_at !== undefined) {
      const local = toLocalIso(new Date(input.eaten_at), this.timezone);
      return {
        food_day: input.food_day ?? foodDayFor(local, settings.day_start),
        eaten_at: input.eaten_at,
        assumed: input.food_day === undefined ? ['food_day'] : [],
      };
    }
    if (input.food_day === undefined) {
      return {
        food_day: foodDayFor(now, settings.day_start),
        eaten_at: now,
        assumed: ['food_day', 'eaten_at'],
      };
    }
    const isPresent =
      input.food_day === foodDayFor(now, settings.day_start) ||
      input.food_day === now.slice(0, 10);
    return {
      food_day: input.food_day,
      eaten_at: isPresent ? now : null,
      assumed: isPresent ? ['eaten_at'] : [],
    };
  }

  resolveDay(input: WhenInput): ResolvedDay {
    return this.resolveDayWith(input, this.currentSettings());
  }

  resolve(input: WhenInput): ResolvedWhen {
    const settings = this.currentSettings();
    const day = this.resolveDayWith(input, settings);
    const {eaten_at: eatenAt} = day;
    if (input.meal !== undefined) {
      if (eatenAt !== null) {
        return {...day, eaten_at: eatenAt, meal: input.meal};
      }
      return {
        food_day: day.food_day,
        eaten_at: this.usualTimeWith(day.food_day, input.meal, settings),
        time_assumed: true,
        meal: input.meal,
        assumed: [...day.assumed, 'eaten_at'],
      };
    }
    if (eatenAt === null) {
      throw new CrumbError(
        'meal_required',
        `There is no time for ${day.food_day}, so the meal cannot be assumed. ` +
          'Send meal (breakfast, lunch, snack or dinner) or eaten_at.',
      );
    }
    const local = toLocalIso(new Date(eatenAt), this.timezone);
    return {
      ...day,
      eaten_at: eatenAt,
      meal: mealForClock(local.slice(11, 16), settings.meal_times),
      assumed: [...day.assumed, 'meal'],
    };
  }

  usualTime(foodDay: string, meal: Meal | null): string {
    return this.usualTimeWith(foodDay, meal, this.currentSettings());
  }

  moveTime(eatenAt: string, fromDay: string, toDay: string): string {
    const now = this.clock.now();
    return notLaterThanNow(
      moveEntryTime(eatenAt, fromDay, toDay, this.timezone),
      toDay,
      now,
      toLocalIso(now, this.timezone),
      this.currentSettings().day_start,
    );
  }

  private usualTimeWith(
    foodDay: string,
    meal: Meal | null,
    settings: UserSettings,
  ): string {
    const dayStart = settings.day_start;
    const clock = usualClock(meal, settings);
    // A clock time before the day start is on the next calendar date.
    const calendarDay = clock < dayStart ? addDays(foodDay, 1) : foodDay;
    // Some very old and very late dates have no local time that Crumb can read.
    const fallback = `${foodDay}T12:00:00+00:00`;
    if (!hasLocalTimes(calendarDay)) return fallback;
    let instant = resolveWallTime(
      calendarDay,
      Number(clock.slice(0, 2)),
      Number(clock.slice(3, 5)),
      0,
      this.timezone,
    );
    let time = toLocalIso(instant, this.timezone);
    // A clock change can move the time into the next food day.
    if (isLocalIso(time) && foodDayFor(time, dayStart) > foodDay) {
      instant = new Date(instant.getTime() - 60 * 60 * 1000);
      time = toLocalIso(instant, this.timezone);
    }
    if (!isLocalIso(time)) return fallback;
    const now = this.clock.now();
    return notLaterThanNow(
      time,
      foodDay,
      now,
      toLocalIso(now, this.timezone),
      dayStart,
    );
  }
}
