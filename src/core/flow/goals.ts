/** @fileoverview `setGoal` and `getGoals`. */
import type {Goal, SetGoalInput, SetGoalOutput} from '../../schemas/log.ts';
import type {ListGoals} from '../metrics/types.ts';
import type {CrumbDeps} from './flow_types.ts';

/** Stores the goals and returns the ones active today. */
export function setGoal(deps: CrumbDeps, input: SetGoalInput): SetGoalOutput {
  const today = deps.rules.today();
  const goals: Goal[] = (input.goals ?? []).map(goal => ({
    ...goal,
    start_date: goal.start_date ?? today,
  }));
  deps.goals.set(goals);
  return {goals: deps.goals.forDay(today), history: deps.goals.list()};
}

/** See `ListGoals`. Owner: L5. */
export const getGoals: ListGoals = () => {
  throw new Error('not ready');
};
