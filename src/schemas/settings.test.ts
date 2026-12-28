import {describe, expect, it} from 'vitest';
import {
  clockTimeSchema,
  mealStartSchema,
  saveSettingsInputSchema,
  settingsSchema,
} from './settings.ts';

describe('settings schemas', () => {
  it('accepts clock times from 00:00 to 23:59', () => {
    expect(clockTimeSchema.parse('00:00')).toBe('00:00');
    expect(clockTimeSchema.parse('23:59')).toBe('23:59');
    expect(clockTimeSchema.safeParse('24:00').success).toBe(false);
    expect(clockTimeSchema.safeParse('9:05').success).toBe(false);
    expect(clockTimeSchema.safeParse('12:60').success).toBe(false);
  });

  it('parses meal starts and settings', () => {
    expect(mealStartSchema.parse({time: '05:00', meal: 'breakfast'})).toEqual({
      time: '05:00',
      meal: 'breakfast',
    });
    const settings = settingsSchema.parse({
      meal_times: [{time: '00:00', meal: 'snack'}],
      day_start: '00:00',
    });
    expect(settings.meal_times).toHaveLength(1);
    expect(settingsSchema.shape.meal_times.description).toContain(
      'last meal continues past midnight',
    );
    expect(settingsSchema.shape.day_start.description).toContain(
      'new food day starts',
    );
  });

  it('keeps both save fields optional and allows up to 24 meal times', () => {
    expect(saveSettingsInputSchema.parse({})).toEqual({});
    expect(
      saveSettingsInputSchema.parse({
        meal_times: [
          {time: '05:00', meal: 'breakfast'},
          {time: '05:00', meal: 'breakfast'},
        ],
      }).meal_times,
    ).toHaveLength(2);
    const twentyFive = Array.from({length: 25}, () => ({
      time: '05:00',
      meal: 'breakfast',
    }));
    expect(
      saveSettingsInputSchema.safeParse({meal_times: twentyFive}).success,
    ).toBe(false);
  });
});
