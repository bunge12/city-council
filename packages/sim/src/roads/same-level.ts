// The same-level highway rule of M5.6-14, in a module of its own so a test
// can build a junction the way a city saved before the rule holds one.

/**
 * One road leaving a junction: whether it is a two-way highway, a one-way
 * highway, or neither, and the way it leaves, a unit vector in plan.
 */
export interface JunctionArm {
  kind: "twoWay" | "oneWay" | "other";
  x: number;
  z: number;
}

/**
 * Whether a junction breaks the same-level rule (M5.6-14): three or more
 * pieces of two-way highway meet (a T or a crossing), a two-way highway
 * meets a one-way one passing through (a T on one carriageway), or two
 * one-way highways pass through it (a crossing of carriageways). A one-way
 * highway passes through where two of its pieces leave more than 120
 * degrees apart. A two-way highway splitting into its two one-way
 * carriageways, whose pieces leave on the same side, a one-way highway or a
 * ramp merging onto a carriageway, and one highway carrying on from another
 * stay allowed. Only add, multiply and compare, so it is exact.
 */
export function sameLevelHighwaysBroken(arms: readonly JunctionArm[]): boolean {
  let twoWay = 0;
  const oneWay: JunctionArm[] = [];
  for (const arm of arms) {
    if (arm.kind === "twoWay") twoWay++;
    else if (arm.kind === "oneWay") oneWay.push(arm);
  }
  if (twoWay >= 3) return true;
  let through = 0;
  for (let i = 0; i < oneWay.length; i++) {
    for (let k = i + 1; k < oneWay.length; k++) {
      const p = oneWay[i] as JunctionArm;
      const q = oneWay[k] as JunctionArm;
      if (p.x * q.x + p.z * q.z < -0.5) through++;
    }
  }
  return (twoWay >= 1 && through >= 1) || through >= 2;
}
