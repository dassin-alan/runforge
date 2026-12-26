import type { RetryPolicy } from "../domain/workflow.js";

/**
 * Deterministic integer exponential backoff in ticks.
 *
 * delay = min(initialBackoffTicks * multiplier^(attempt-1), maxBackoffTicks)
 *
 * Example: initial=2, multiplier=2, max=5 => 2, 4, 5, 5, ...
 *
 * `attempt` is the 1-based attempt number that just failed.
 */
export function calculateBackoff(attempt: number, policy: RetryPolicy): number {
  let value = policy.initialBackoffTicks;
  for (let i = 1; i < attempt; i++) {
    value = value * policy.multiplier;
  }
  value = Math.floor(value);
  return Math.min(value, policy.maxBackoffTicks);
}
