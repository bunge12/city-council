// Runs part of a test with the split between modes changed (M6-07). The
// split reads its rules from the balance on each call, so a change here
// holds until it is put back.

import { TRAFFIC_BALANCE } from "../src/traffic/balance";

/** Runs `body` with the longest walk set to `metres`, and puts the balance back after. At 0 no trip walks, as before M6. */
export function withLongestWalk<T>(metres: number, body: () => T): T {
  const rule = TRAFFIC_BALANCE.modes.longestWalkMetres;
  const was = rule.value;
  rule.value = metres;
  try {
    return body();
  } finally {
    rule.value = was;
  }
}

/** Runs `body` with the longest ride by bike set to `metres` (M6-11), and puts the balance back after. At 0 no trip rides. */
export function withLongestRide<T>(metres: number, body: () => T): T {
  const rule = TRAFFIC_BALANCE.modes.cycling.longestRideMetres;
  const was = rule.value;
  rule.value = metres;
  try {
    return body();
  } finally {
    rule.value = was;
  }
}

/** Runs `body` with no trip on foot or by bike: every trip drives, as before M6. */
export function withoutWalking<T>(body: () => T): T {
  return withLongestWalk(0, () => withLongestRide(0, body));
}
