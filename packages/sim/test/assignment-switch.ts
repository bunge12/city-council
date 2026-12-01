// Switches the daily assignment job (#477) for part of a test. It runs by
// default since #478. A test that turns a city built on today's code into a
// save of a version from before the job (migrate.test.ts) turns it off, as
// it was for every city of that version.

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
  return assignmentSwitched(true);
}

/** Turns the daily assignment job off for every test in the file: call at the top level. Returns the function that puts it back. */
export function assignmentOff(): () => void {
  return assignmentSwitched(false);
}

function assignmentSwitched(on: boolean): () => void {
  const was = TRAFFIC_BALANCE.assignment.enabled;
  TRAFFIC_BALANCE.assignment.enabled = on;
  return () => void (TRAFFIC_BALANCE.assignment.enabled = was);
}
