// Runs part of a test with the daily assignment job on (#477). It ships off
// in traffic.json until #478 makes it fit its window on the scale cities.

import { TRAFFIC_BALANCE } from "../src/traffic/balance";

/** Runs `body` with the daily assignment job on, and puts the switch back after. */
export function withAssignment<T>(body: () => T): T {
  const was = TRAFFIC_BALANCE.assignment.enabled;
  TRAFFIC_BALANCE.assignment.enabled = true;
  try {
    return body();
  } finally {
    TRAFFIC_BALANCE.assignment.enabled = was;
  }
}

/** Turns the daily assignment job on for every test in the file: call at the top level. Returns the function that puts it back. */
export function assignmentOn(): () => void {
  const was = TRAFFIC_BALANCE.assignment.enabled;
  TRAFFIC_BALANCE.assignment.enabled = true;
  return () => void (TRAFFIC_BALANCE.assignment.enabled = was);
}
