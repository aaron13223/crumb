import {describe, expect, it} from 'vitest';
import {FixedClock} from '../../../tests/fixtures/core.ts';
import {ClockDayRules} from './day_rules.ts';

function rulesFor(now = '2027-06-01T00:00:00Z') {
  return new ClockDayRules(new FixedClock(now), 'Asia/Kolkata');
}

describe('ClockDayRules.moveTime', () => {
  it('keeps the local clock time on another day', () => {
    const rules = rulesFor();
    expect(
      rules.moveTime('2026-12-27T13:05:00+05:30', '2026-12-27', '2026-12-28'),
    ).toBe('2026-12-28T13:05:00+05:30');
  });

  it('keeps a time after midnight on the next calendar day', () => {
    const rules = rulesFor();
    expect(
      rules.moveTime('2026-12-27T01:30:00+05:30', '2026-12-26', '2026-12-27'),
    ).toBe('2026-12-28T01:30:00+05:30');
  });

  it('uses the local time of an input with another offset', () => {
    const rules = new ClockDayRules(
      new FixedClock('2027-06-01T00:00:00Z'),
      'Europe/Berlin',
    );
    expect(
      rules.moveTime('2026-07-01T10:00:00Z', '2026-07-01', '2026-07-02'),
    ).toBe('2026-07-02T12:00:00+02:00');
  });

  it('uses the offset of the new date across daylight saving time', () => {
    const rules = new ClockDayRules(
      new FixedClock('2027-06-01T00:00:00Z'),
      'Europe/Berlin',
    );
    expect(
      rules.moveTime('2026-01-15T12:00:00+01:00', '2026-01-15', '2026-07-15'),
    ).toBe('2026-07-15T12:00:00+02:00');
    expect(
      rules.moveTime('2026-07-15T12:00:00+02:00', '2026-07-15', '2026-01-15'),
    ).toBe('2026-01-15T12:00:00+01:00');
  });

  it('moves a missing clock time forward by the spring gap', () => {
    const berlin = new ClockDayRules(
      new FixedClock('2027-06-01T00:00:00Z'),
      'Europe/Berlin',
    );
    expect(
      berlin.moveTime('2026-03-28T02:30:00+01:00', '2026-03-28', '2026-03-29'),
    ).toBe('2026-03-29T03:30:00+02:00');

    const newYork = new ClockDayRules(
      new FixedClock('2027-06-01T00:00:00Z'),
      'America/New_York',
    );
    expect(
      newYork.moveTime('2026-03-07T02:30:00-05:00', '2026-03-07', '2026-03-08'),
    ).toBe('2026-03-08T03:30:00-04:00');
  });

  it('uses the first of two equal clock times in a fall change', () => {
    const rules = new ClockDayRules(
      new FixedClock('2027-06-01T00:00:00Z'),
      'Europe/Berlin',
    );
    expect(
      rules.moveTime('2026-10-24T02:30:00+02:00', '2026-10-24', '2026-10-25'),
    ).toBe('2026-10-25T02:30:00+02:00');
  });

  it('gives now when the new time is later than now', () => {
    const rules = rulesFor('2026-12-27T13:05:00+05:30');
    expect(
      rules.moveTime('2026-12-27T14:00:00+05:30', '2026-12-27', '2026-12-27'),
    ).toBe('2026-12-27T13:05:00+05:30');
    expect(
      rules.moveTime('2026-12-27T13:05:00+05:30', '2026-12-27', '2026-12-27'),
    ).toBe('2026-12-27T13:05:00+05:30');
  });

  it('accepts an optional settings reader in the constructor', () => {
    const rules = new ClockDayRules(new FixedClock(), 'Asia/Kolkata', {
      read: () => ({meal_times: [], day_start: '00:00'}),
    });
    expect(rules.today()).toBe('2026-12-27');
  });

  it('gives now for a moved time later than now after midnight', () => {
    const early = rulesFor('2026-12-28T01:29:00+05:30');
    expect(
      early.moveTime('2026-12-27T01:30:00+05:30', '2026-12-26', '2026-12-27'),
    ).toBe('2026-12-28T01:29:00+05:30');
    const exact = rulesFor('2026-12-28T01:30:00+05:30');
    expect(
      exact.moveTime('2026-12-27T01:30:00+05:30', '2026-12-26', '2026-12-27'),
    ).toBe('2026-12-28T01:30:00+05:30');
  });
});
