// Builds the way a city saved before M5.6-14 did, when two highways could
// still meet at one level. A test file that uses `beforeTheRule` mocks
// `../src/roads/same-level` with `sameLevelRuleMock`, so the rule reads
// `rule.on`; the sim itself has no way to turn the rule off.

import type { sameLevelHighwaysBroken } from "../src/roads/same-level";

export const rule = { on: true };

/** Runs `build` with the same-level rule off, as a city saved before the rule was built, then turns it back on. */
export function beforeTheRule<T>(build: () => T): T {
  rule.on = false;
  try {
    return build();
  } finally {
    rule.on = true;
  }
}

/** The mocked module: the real rule while `rule.on`, none while a `beforeTheRule` build runs. */
export function sameLevelRuleMock(real: { sameLevelHighwaysBroken: typeof sameLevelHighwaysBroken }): { sameLevelHighwaysBroken: typeof sameLevelHighwaysBroken } {
  return { sameLevelHighwaysBroken: (twoWay, oneWayThrough) => rule.on && real.sameLevelHighwaysBroken(twoWay, oneWayThrough) };
}
