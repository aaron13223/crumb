/** @fileoverview User settings for meal times and the start of the food day. */
import type {SaveSettingsInput, UserSettings} from '../../schemas/settings.ts';

/** The settings that the user can change. */
export interface SettingsService {
  /** The stored settings, or the defaults when no row exists. */
  read(): UserSettings;
  /** Saves the given fields and returns the settings in effect. */
  save(input: SaveSettingsInput): UserSettings;
}

/** The settings when no row exists. */
export const DEFAULT_USER_SETTINGS: UserSettings = {
  day_start: '00:00',
  meal_times: [
    {time: '05:00', meal: 'breakfast'},
    {time: '11:00', meal: 'lunch'},
    {time: '16:00', meal: 'snack'},
    {time: '19:00', meal: 'dinner'},
    {time: '00:00', meal: 'snack'},
  ],
};
