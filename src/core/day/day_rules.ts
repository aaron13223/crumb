/** @fileoverview Fallback rules for the food day, the time and the meal. */
import type {Meal} from '../../schemas/common.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {
  DayRules,
  ResolvedDay,
  ResolvedWhen,
  WhenInput,
} from '../contracts/log.ts';
import type {Clock} from '../contracts/platform.ts';
import type {SettingsService} from '../contracts/settings.ts';
import {moveTime as moveEntryTime, toLocalIso} from './move_time.ts';

export {toLocalIso};

/** The meal for a clock hour, the same as `day.py` with no wake event. */
export function mealForHour(hour: number): Meal {
  if (hour >= 5 && hour <= 10) return 'breakfast';
  if (hour >= 11 && hour <= 15) return 'lunch';
  if (hour >= 16 && hour <= 18) return 'snack';
  if (hour >= 19 && hour <= 23) return 'dinner';
  return 'snack';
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

  today(): string {
    return toLocalIso(this.clock.now(), this.timezone).slice(0, 10);
  }

  resolveDay(input: WhenInput): ResolvedDay {
    const now = toLocalIso(this.clock.now(), this.timezone);
    if (input.eaten_at !== undefined) {
      const local = toLocalIso(new Date(input.eaten_at), this.timezone);
      return {
        food_day: input.food_day ?? local.slice(0, 10),
        eaten_at: input.eaten_at,
        assumed: input.food_day === undefined ? ['food_day'] : [],
      };
    }
    if (input.food_day === undefined) {
      return {
        food_day: now.slice(0, 10),
        eaten_at: now,
        assumed: ['food_day', 'eaten_at'],
      };
    }
    const isToday = input.food_day === now.slice(0, 10);
    return {
      food_day: input.food_day,
      eaten_at: isToday ? now : null,
      assumed: isToday ? ['eaten_at'] : [],
    };
  }

  resolve(input: WhenInput): ResolvedWhen {
    const day = this.resolveDay(input);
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
      meal: mealForHour(Number(local.slice(11, 13))),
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
