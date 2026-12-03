// M5-29 (#568): volumes and capacity per direction. The commute town
// (commute-town.ts) is a district of homes served by one avenue, which
// every commute to the offices and shops 2 km south drives along. In the
// morning peak the commutes go south, in the evening peak they come back
// north. Each direction of the avenue has half its lanes, its own volume
// and its own time, so the side the commutes use fills while the other
// stays clear, and the two swap between the peaks.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cloneState } from "../src/state";
import { step, type SimState } from "../src/index";
import { PERIODS } from "../src/traffic/balance";
import { BACKWARD, FORWARD, trafficCapacity, trafficLoad, trafficTime, trafficVolume } from "../src/traffic/traffic";
import { roadTypeIndex } from "../src/roads/balance";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { freeFlowTime } from "../src/roads/routing";
import { AVENUE_NORTH, AVENUE_SOUTH, commuteTown } from "./commute-town";
import { assignmentOn } from "./assignment-switch";

const DAY = 100;
const MORNING = PERIODS.indexOf("morningPeak");
const EVENING = PERIODS.indexOf("eveningPeak");

let restore: () => void = () => undefined;
let town: SimState;
beforeAll(() => {
  restore = assignmentOn();
  town = commuteTown();
}, 300_000);
afterAll(() => restore());

/** The avenue's segments between the homes and the workplaces, each with the direction that drives it south. */
function avenue(state: SimState): { seg: number; south: number; north: number }[] {
  const net = state.roads;
  const type = roadTypeIndex("avenue");
  const out: { seg: number; south: number; north: number }[] = [];
  for (let seg = 0; seg < segmentIdLimit(net); seg++) {
    if (!isSegment(net, seg) || net.segType[seg] !== type) continue;
    const az = net.nodeZ[net.segA[seg] ?? 0] ?? 0;
    const bz = net.nodeZ[net.segB[seg] ?? 0] ?? 0;
    if (net.nodeX[net.segA[seg] ?? 0] !== AVENUE_NORTH.x || Math.min(az, bz) < AVENUE_NORTH.z || Math.max(az, bz) > AVENUE_SOUTH.z) continue;
    const south = bz > az ? FORWARD : BACKWARD;
    out.push({ seg, south, north: 1 - south });
  }
  return out;
}

describe("volumes and capacity per direction (#568)", () => {
  it("fills the avenue's lanes toward the offices in the morning peak and toward the homes in the evening, with the other side clear", () => {
    const state = cloneState(town);
    // Six rounds of the four periods' jobs, so each peak's volumes have blended in.
    for (let k = 0; k < 24 * DAY; k++) step(state);
    const segs = avenue(state);
    expect(segs.length).toBeGreaterThan(0);
    for (const { seg, south, north } of segs) {
      const t0 = freeFlowTime(state.roads, seg, true);
      // Morning: the commutes go south, over the southbound lanes' capacity; the northbound lanes are under theirs.
      expect(trafficLoad(state, seg, MORNING, south), `segment ${seg} southbound, morning`).toBeGreaterThan(1);
      expect(trafficLoad(state, seg, MORNING, north), `segment ${seg} northbound, morning`).toBeLessThan(1);
      expect(trafficTime(state, seg, MORNING, south)).toBeGreaterThan(1.15 * t0);
      expect(trafficTime(state, seg, MORNING, north)).toBeLessThan(trafficTime(state, seg, MORNING, south));
      // Evening: the reverse.
      expect(trafficLoad(state, seg, EVENING, north), `segment ${seg} northbound, evening`).toBeGreaterThan(1);
      expect(trafficLoad(state, seg, EVENING, south), `segment ${seg} southbound, evening`).toBeLessThan(1);
      expect(trafficTime(state, seg, EVENING, south)).toBeLessThan(trafficTime(state, seg, EVENING, north));
      // Each direction is set against its own half of the lanes.
      expect(trafficCapacity(state.roads, seg, MORNING, south)).toBe(trafficCapacity(state.roads, seg, MORNING, north));
      expect(trafficLoad(state, seg, MORNING, south)).toBe(trafficVolume(state, seg, MORNING, south) / trafficCapacity(state.roads, seg, MORNING, south));
    }
  }, 300_000);
});
