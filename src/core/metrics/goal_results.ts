/** @fileoverview Goal results. Owner: L4. */
import type {Goal} from '../../schemas/log.ts';
import type {GoalResult} from '../../schemas/metrics.ts';
import {TARGET_TOLERANCE_PERCENT} from './types.ts';
import type {DayValue, JudgeGoals} from './types.ts';

/** A goal that is not ended. */
type ActiveGoal = Goal & {readonly amount: number};

type Outcome = 'met' | 'not_met' | 'below' | 'within' | 'above' | 'not_certain';

/** Much smaller than one step of a day sum, and larger than a float error. */
const FLOAT_SLACK = 1e-6;

function isActive(goal: Goal): goal is ActiveGoal {
  return goal.amount !== null;
}

/**
 * The result of one day. With missing values, `known` is only the minimum of
 * the true sum. Then only a result that a larger sum cannot change is certain.
 */
function judgeDay(goal: ActiveGoal, {known, missing}: DayValue): Outcome {
  const exact = missing === 0;
  const {amount} = goal;
  if (goal.kind === 'minimum') {
    if (known >= amount) return 'met';
    return exact ? 'not_met' : 'not_certain';
  }
  if (goal.kind === 'maximum') {
    if (known > amount) return 'not_met';
    return exact ? 'met' : 'not_certain';
  }
  let below: boolean;
  let above: boolean;
  if (goal.kind === 'range') {
    below = known < amount;
    // The database gives each range a maximum.
    above = known > (goal.amount_max ?? Infinity);
  } else {
    // Times 100, because `amount * 1.15` has a float error.
    const scaled = known * 100;
    below = amount * (100 - TARGET_TOLERANCE_PERCENT) - scaled > FLOAT_SLACK;
    above = scaled - amount * (100 + TARGET_TOLERANCE_PERCENT) > FLOAT_SLACK;
  }
  if (above) return 'above';
  if (!exact) return 'not_certain';
  return below ? 'below' : 'within';
}

/** A result with 0 days, with only the counters of its kind. */
function emptyResult(goal: ActiveGoal): GoalResult {
  const counters =
    goal.kind === 'minimum' || goal.kind === 'maximum'
      ? {met: 0, not_met: 0}
      : {below: 0, within: 0, above: 0};
  return {
    kind: goal.kind,
    amount: goal.amount,
    amount_max: goal.kind === 'range' ? (goal.amount_max ?? null) : null,
    tolerance_percent: goal.kind === 'target' ? TARGET_TOLERANCE_PERCENT : null,
    start_date: goal.start_date,
    days: 0,
    ...counters,
    not_certain: 0,
  };
}

/** See `JudgeGoals`. */
export const judgeGoals: JudgeGoals = (metric, values, goals) => {
  const newestFirst = goals
    .filter(goal => goal.metric === metric)
    .sort((a, b) => b.start_date.localeCompare(a.start_date));
  const results = new Map<string, GoalResult>();
  for (const value of values) {
    const goal = newestFirst.find(row => row.start_date <= value.food_day);
    if (goal === undefined || !isActive(goal)) continue;
    const result = results.get(goal.start_date) ?? emptyResult(goal);
    const outcome = judgeDay(goal, value);
    result.days += 1;
    result[outcome] = (result[outcome] ?? 0) + 1;
    results.set(goal.start_date, result);
  }
  return [...results.values()].sort((a, b) =>
    a.start_date.localeCompare(b.start_date),
  );
};
