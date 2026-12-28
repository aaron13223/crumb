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

/** The time as ISO 8601 with the offset of the timezone, to the second. */
export function toLocalIso(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'longOffset',
  }).formatToParts(date);
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  const offset = get('timeZoneName').replace('GMT', '') || '+00:00';
  return (
    `${get('year')}-${get('month')}-${get('day')}` +
    `T${get('hour')}:${get('minute')}:${get('second')}${offset}`
  );
}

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

  constructor(clock: Clock, timezone: string) {
    this.clock = clock;
    this.timezone = timezone;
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
}
