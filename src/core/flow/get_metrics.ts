/** @fileoverview `getMetrics`: the figures of a period. */
import type {GetMetricsInput, GetMetricsOutput} from '../../schemas/metrics.ts';
import type {CrumbDeps} from './flow_types.ts';

/** Reads the metrics. */
export function getMetrics(
  deps: CrumbDeps,
  input: GetMetricsInput,
): GetMetricsOutput {
  return deps.metrics.read(input);
}
