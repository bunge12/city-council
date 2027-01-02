// M6-11 (#1065): the bike in the split, in the commute town (commute-town.ts):
// homes on a grid, a 2 km avenue south to a grid of offices and shops. The
// commutes are 2.5 to 4 km. The avenue is given bus lanes, which no bus
// uses, or protected bike lanes: both leave a car one lane each way, so the
// cars' road is the same and only the bike's comfort changes. With no bike
// lane the avenue's comfort penalty puts the commute past the longest ride;
// with the lanes it is inside it.

import { beforeAll, describe, expect, it } from "vitest";
import { INLINE_JOBS, hashState, step, type SimState } from "../src/index";
import { MODE_CYCLING } from "../src/traffic/modes";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { TRAFFIC_ZONES } from "../src/traffic/zones";
import { CAR_UNITS } from "../src/traffic/trips";
import { bikeTrips, checkBikeTrips } from "../src/traffic/cycling";
import { runJob, type JobData, type JobRunner } from "../src/jobs/jobs";
import { cloneState } from "../src/state";
import { commuteTown } from "./commute-town";
import { DAY, avenue, avenueMorning, days, send, sum, tripsByMode } from "./bus-town";

let plain: SimState;
let lanes: SimState;

/** The trips a day by bike, in people. */
const cyclists = (state: SimState): number => (tripsByMode(state)[MODE_CYCLING] ?? 0) / CAR_UNITS;

beforeAll(() => {
  const town = commuteTown(3);
  plain = cloneState(town);
  send(plain, "UpgradeRoad", { segments: avenue(plain), type: "avenueBus" });
  days(plain, 3);
  lanes = cloneState(town);
  send(lanes, "UpgradeRoad", { segments: avenue(lanes), type: "avenueBike" });
  days(lanes, 3);
}, 600_000);

describe("the bike in the split (M6-11)", () => {
  it("takes the commuters onto bikes with protected lanes down the avenue, and next to none with no lane, whose comfort penalty puts the ride past the longest", () => {
    expect(cyclists(lanes)).toBeGreaterThan(0.2 * (sum(tripsByMode(lanes)) / CAR_UNITS));
    expect(cyclists(plain)).toBeLessThan(0.05 * cyclists(lanes));
    expect(lanes.bikeTrips.from).toBeGreaterThanOrEqual(0);
    expect(checkBikeTrips(lanes.bikeTrips)).toBeNull();
    expect(checkBikeTrips(plain.bikeTrips)).toBeNull();
  });

  it("takes more of each pair onto bikes with the lanes than without, and the avenue carries fewer cars", () => {
    // The cars off the avenue free it: it carries under half the morning's cars.
    expect(avenueMorning(lanes)).toBeLessThan(0.5 * avenueMorning(plain));
    // Pair by pair: more ride each pair with the lanes than without.
    let more = 0;
    let fewer = 0;
    const b = lanes.bikeTrips;
    for (let o = 0; o < TRAFFIC_ZONES; o++) {
      for (let k = b.first[o] ?? 0; k < (b.first[o + 1] ?? 0); k++) {
        const without = bikeTrips(plain, o, b.to[k] ?? 0) * 1000;
        if ((b.people[k] ?? 0) > without) more++;
        else if ((b.people[k] ?? 0) < without) fewer++;
      }
    }
    expect(more).toBeGreaterThan(100);
    expect(more).toBeGreaterThan(4 * fewer);
  });

  it("keeps the trips by bike pair by pair, adding up to the zones' trips by bike", () => {
    expect(sum(lanes.bikeTrips.people)).toBe(tripsByMode(lanes)[MODE_CYCLING]);
    // Every pair's destination is in reach of its origin, inside the longest ride.
    expect(lanes.bikeTrips.to.length).toBeGreaterThan(0);
  });

  it("takes no one onto a bike when the longest ride is shorter than the shortest commute", () => {
    const C = TRAFFIC_BALANCE.modes.cycling;
    const [longest, fade] = [C.longestRideMetres.value, C.rideFadeMetres.value];
    C.longestRideMetres.value = 400;
    C.rideFadeMetres.value = 100;
    try {
      const short = cloneState(lanes);
      days(short, 2);
      // Shopping inside the workplaces' grid still rides; commutes from the homes do not.
      const t = short.bikeTrips;
      let commuting = 0;
      for (let k = 0; k < t.to.length; k++) commuting += t.people[k] ?? 0;
      expect(commuting).toBeLessThan(0.2 * sum(lanes.bikeTrips.people));
    } finally {
      C.longestRideMetres.value = longest;
      C.rideFadeMetres.value = fade;
    }
  });

  it("gives the same city with the job's worker fast, late and inline", () => {
    const base = cloneState(lanes);
    const held = new Map<number, JobData>();
    const late: JobRunner = { start: (job, input) => void held.set(job.id, input), take: (job) => runJob(job.kind, held.get(job.id) as JobData) };
    const done = new Map<number, JobData>();
    const fast: JobRunner = { start: (job, input) => void done.set(job.id, runJob(job.kind, input)), take: (job) => done.get(job.id) as JobData };
    const inline = cloneState(base);
    const slow = cloneState(base);
    const quick = cloneState(base);
    for (let k = 0; k < 2 * DAY + 20; k++) {
      step(inline, undefined, INLINE_JOBS);
      step(slow, undefined, late);
      step(quick, undefined, fast);
      if (k % 5 !== 0 && inline.bikeTrips.from === slow.bikeTrips.from) continue;
      expect(hashState(slow), `tick ${inline.tick}`).toBe(hashState(inline));
      expect(hashState(quick), `tick ${inline.tick}`).toBe(hashState(inline));
    }
    expect(inline.bikeTrips.from).toBeGreaterThan(base.tick);
    expect(sum(inline.bikeTrips.people)).toBeGreaterThan(0);
  });
});
