// The same-level highway rule of M5.6-14, in a module of its own so a test
// can build a junction the way a city saved before the rule holds one.

/**
 * Whether a junction breaks the same-level rule (M5.6-14): three or more
 * pieces of two-way highway meet (a T, or a crossing), or a two-way highway
 * meets a one-way one passing through, which is a T on one carriageway. A
 * two-way highway splitting into its two one-way carriageways at its end,
 * a one-way highway or a ramp merging onto a carriageway, and one highway
 * carrying on from another stay allowed. By the kinds that meet and whether
 * a one-way passes through, so no angle is worked out.
 */
export function sameLevelHighwaysBroken(twoWay: number, oneWayThrough: boolean): boolean {
  return twoWay >= 3 || (twoWay >= 1 && oneWayThrough);
}
