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
import {moveTime as moveEntryTime, toLocalIso} from './move_time.ts';

export {toLocalIso};

function previousDay(day: string): string {
  const date = new Date(
    Date.UTC(
      Number(day.slice(0, 4)),
      Number(day.slice(5, 7)) - 1,
      Number(day.slice(8, 10)) - 1,
    ),
  );
  return date.toISOString().slice(0, 10);
}

function foodDayFor(local: string, dayStart: string): string {
  const calendarDay = local.slice(0, 10);
  // Compare clock text, so daylight saving changes do not move the food day.
  return local.slice(11, 16) < dayStart
    ? previousDay(calendarDay)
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
    if (input.meal !== undefined) return {...day, meal: input.meal};
    if (day.eaten_at === null) {
      throw new CrumbError(
        'meal_required',
        `There is no time for ${day.food_day}, so the meal cannot be assumed. ` +
          'Send meal (breakfast, lunch, snack or dinner) or eaten_at.',
      );
    }
    const local = toLocalIso(new Date(day.eaten_at), this.timezone);
    return {
      ...day,
      meal: mealForClock(local.slice(11, 16), settings.meal_times),
      assumed: [...day.assumed, 'meal'],
    };
  }

  moveTime(eatenAt: string, fromDay: string, toDay: string): string | null {
    return moveEntryTime(
      eatenAt,
      fromDay,
      toDay,
      this.timezone,
      this.clock.now(),
    );
  }
}
