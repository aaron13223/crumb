/** @fileoverview `setGoal` and `getGoals`. */
import type {Goal, SetGoalInput, SetGoalOutput} from '../../schemas/log.ts';
import type {ListGoals} from '../metrics/types.ts';
import type {CrumbDeps} from './flow_types.ts';

/** See `ListGoals`. */
export const getGoals: ListGoals = deps => ({
  goals: deps.goals.forDay(deps.rules.today()),
  history: deps.goals.list(),
});

/** Stores the goals, if there are goals, and then gives what `getGoals` gives. */
export function setGoal(deps: CrumbDeps, input: SetGoalInput): SetGoalOutput {
  const goals = input.goals ?? [];
  if (goals.length > 0) {
    const today = deps.rules.today();
    deps.goals.set(
      goals.map((goal): Goal => ({
        ...goal,
        start_date: goal.start_date ?? today,
      })),
    );
  }
  return getGoals(deps);
}
