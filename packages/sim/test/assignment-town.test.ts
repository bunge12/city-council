import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cloneState } from "../src/state";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { deserialize, fundCity, hashState, serialize, step, type SimState } from "../src/index";
import { isSegment } from "../src/roads/network";
import { ROAD_TYPES } from "../src/roads/balance";
import { freeFlowTime } from "../src/roads/routing";
import { runJob, type JobData, type JobRunner } from "../src/jobs/jobs";
import { applyAssignment, assignmentInput, assignmentPeriods, assignmentRoutes, blendPeriod, figureIndex, nearTrip, pairRoute, passCosts, passOf, passTurns, prepareAssignment, runAssignment } from "../src/traffic/assign";
import { OUTSIDE_DESTINATION, TRIP_CLASSES, tripZonesOf, noWalking } from "../src/traffic/trips";
import { tradeOf } from "../src/traffic/trade";
import { tradeIndex, tradeSample } from "../src/traffic/trade-figures";
import { historyOf } from "../src/stats/stats";
import { isMonthStart } from "../src/calendar";
import { TRAFFIC_ZONES, zoneJoins } from "../src/traffic/zones";
import { replayFrom } from "../src/replay";
import { CARS_PER_TRUCK, FORWARD, TRAFFIC_DIRECTIONS, applyTrafficDelta, blendShareOf, checkTraffic, trafficDelta, landedPeriods, trafficIndex, trafficRoadVolume, trafficStamp, trafficTime } from "../src/traffic/traffic";
import { assignmentOn } from "./assignment-switch";
import { BEND, DAY, GATE, LAND, MORNING, P, PARTS, SPACING, START, STUB, grownTown, morning, queue, segmentNear, send, toStartTick, untilLanded, untilPeriodLanded } from "./assignment-quarter";
import { roadNoiseSets } from "../src/buildings/where";

// M5-13 (#477): assignment in a town that runs. A small town grown on seed
// 2026 south of its north outside connection, as the trips' (trips.test.ts):
// a street in from the connection's stub and a quarter of 4 by 4 street
// blocks of homes, shops, offices and factories, grown for a month with
// every bar held full (assignment-quarter.ts).

// Every test here runs the daily job, whatever traffic.json says.
let restore: () => void = () => undefined;
let town: SimState;
beforeAll(() => {
  restore = assignmentOn();
  town = grownTown();
}, 300_000);
afterAll(() => restore());

describe("assignment in a town (#477)", () => {
  it("lands once a game day, on the tick chosen when it started", () => {
    const state = cloneState(town);
    toStartTick(state);
    const before = Array.from({ length: P }, (_, p) => morning(state, p));
    step(state);
    const job = state.jobs.flight.find((j) => j.kind === "assignment");
    expect(job?.start).toBe(state.tick - 1);
    expect(job?.land).toBe(state.tick - 1 + LAND - PARTS + 1);
    while (state.tick <= (job?.start ?? 0) + LAND) step(state);
    expect(state.traffic.from).toBe(job?.start);
    expect(state.jobs.flight.some((j) => j.kind === "assignment")).toBe(false);
    // It routed every period its start's game day is given (#569): the two peaks every day, midday on even days and night on odd ones. Any other it left alone.
    const routed = assignmentPeriods(job?.start ?? 0);
    expect(routed).toEqual(Math.floor((job?.start ?? 0) / DAY) % 2 === 0 ? [0, 1, 2] : [0, 2, 3]);
    for (let p = 0; p < P; p++) {
      if (routed.includes(p)) {
        expect(morning(state, p).some((v) => v > 0), `period ${p}`).toBe(true);
        expect(morning(state, p), `period ${p}`).not.toEqual(before[p]);
      } else expect(morning(state, p), `period ${p}`).toEqual(before[p]);
    }
    expect(landedPeriods(state.traffic)).toEqual(routed);
  });

  it("lands the day's balance with its last part, worked out from the copy the job took, and the month's sample keeps its shares (#948)", () => {
    const state = cloneState(town);
    toStartTick(state);
    const expected = tradeOf(assignmentInput(state), tripZonesOf(assignmentInput(state)));
    const before = state.traffic;
    untilLanded(state);
    expect(Array.from(state.traffic.trade)).toEqual(Array.from(expected.zones));
    expect(Array.from(state.traffic.tradeTotals)).toEqual(Array.from(expected.totals));
    // The town's factories need raw materials and its shops goods.
    expect(state.traffic.tradeTotals[tradeIndex(0, "materials", "need")]).toBeGreaterThan(0);
    expect(state.traffic.tradeTotals[tradeIndex(0, "goods", "need")]).toBeGreaterThan(0);
    expect(checkTraffic(state.traffic, state.tick)).toBeNull();
    // A host sends them with the last part.
    const delta = trafficDelta(before, state.traffic, "whole");
    expect(delta?.landed?.trade).toBe(state.traffic.trade);
    expect(applyTrafficDelta(before, delta as NonNullable<typeof delta>).tradeTotals).toBe(state.traffic.tradeTotals);
    // The next month's sample keeps the shares of the last balance landed.
    while (!isMonthStart(state.tick)) step(state);
    const shares = tradeSample(state.traffic.tradeTotals);
    step(state);
    expect(historyOf(state.stats, "materialsImported").at(-1)).toBe(shares.materialsImported);
    expect(historyOf(state.stats, "goodsImported").at(-1)).toBe(shares.goodsImported);
  });

  it("keeps, by period, the job that last routed it, as each output named its periods, whatever the schedule gives its day (#569)", () => {
    const state = cloneState(town);
    const start = state.tick;
    // Midday alone, on a day the schedule gives the peaks and night or the peaks and midday: the output says what landed.
    applyAssignment(state, runAssignment(assignmentInput(state, [1])));
    expect(landedPeriods(state.traffic)).toEqual([1]);
    expect(state.traffic.periodFrom[1]).toBe(start);
    // A later job of the peaks keeps midday's tick.
    state.tick += DAY;
    applyAssignment(state, runAssignment(assignmentInput(state, [0, 2])));
    expect(landedPeriods(state.traffic)).toEqual([0, 2]);
    expect(Array.from(state.traffic.periodFrom)).toEqual([start + DAY, start, start + DAY, state.traffic.periodFrom[3]]);
    expect(checkTraffic(state.traffic, state.tick + 1)).toBeNull();
  });

  it("settles over ten game days with nothing changing, each day's change smaller than the last", () => {
    // The city held still: the same city each day, one job a day on it, as
    // a town where nothing moves would run. The morning peak moves on each
    // day whose job routes it: every day (#569).
    const state = cloneState(town);
    let before = morning(state);
    const changes: number[] = [];
    while (changes.length < 10) {
      const input = assignmentInput(state);
      const output = runAssignment(input);
      state.tick += DAY;
      applyAssignment(state, output);
      const now = morning(state);
      if (!input.periods.includes(MORNING)) {
        expect(now).toEqual(before);
        continue;
      }
      let change = 0;
      for (let seg = 0; seg < now.length; seg++) change += Math.abs((now[seg] ?? 0) - (before[seg] ?? 0));
      changes.push(change);
      before = now;
    }
    expect(changes[0]).toBeGreaterThan(0);
    for (let k = 1; k < changes.length; k++) expect(changes[k], `day ${k + 1}: ${changes.join(", ")}`).toBeLessThan(changes[k - 1] as number);
    // The town has run for weeks since its last road change, so each pass blends at the floor (#952), and with the routes fixed each day closes that share of what is left.
    expect(state.traffic.blendAge[MORNING]).toBeGreaterThan(TRAFFIC_BALANCE.assignment.blendHold.value + 10);
    const floor = TRAFFIC_BALANCE.assignment.blendFloor.value;
    for (let k = 1; k < changes.length; k++) expect((changes[k] as number) / (changes[k - 1] as number), `day ${k + 1}`).toBeCloseTo(1 - floor, 6);
  });

  it("moves traffic off the old route onto a bypass over the next game days", () => {
    // Reached by the dog-leg, which carries everything bound out of town.
    const state = grownTown("detour");
    for (let k = 0; k < 2; k++) untilPeriodLanded(state, MORNING);
    const old = segmentNear(state, STUB, BEND);
    const oldBefore = trafficRoadVolume(state, old, MORNING);
    expect(oldBefore).toBeGreaterThan(0);
    // The bypass: the straight street from the stub to the town.
    send(state, "BuildRoad", { from: STUB, to: GATE, type: "street" });
    const bypass = segmentNear(state, STUB, GATE);
    expect(trafficRoadVolume(state, bypass, MORNING)).toBe(0);
    // A job started before the build lands nothing on the bypass: with the morning peak routed every day (#569), one may be in flight.
    if (state.jobs.flight.some((j) => j.kind === "assignment")) {
      untilLanded(state);
      expect(trafficRoadVolume(state, bypass, MORNING)).toBe(0);
    }
    const olds = [trafficRoadVolume(state, old, MORNING)];
    const bypasses = [0];
    for (let k = 0; k < 3; k++) {
      untilPeriodLanded(state, MORNING);
      olds.push(trafficRoadVolume(state, old, MORNING));
      bypasses.push(trafficRoadVolume(state, bypass, MORNING));
    }
    // The first job to start after the build lands its first blend on the bypass.
    for (let k = 1; k < olds.length; k++) {
      expect(olds[k], `old route: ${olds.join(", ")}`).toBeLessThan(olds[k - 1] as number);
      expect(bypasses[k], `bypass: ${bypasses.join(", ")}`).toBeGreaterThan(bypasses[k - 1] as number);
    }
    expect(bypasses.at(-1) as number).toBeGreaterThan(olds.at(-1) as number);
  });

  it("lands in parts on the ticks fixed when it started, every fourth segment id a tick, and the whole of it on the last (#592)", () => {
    const state = cloneState(town);
    // A morning peak's job, the one land value reads.
    while (!assignmentRoutes(state.tick, MORNING) || state.tick % DAY > START) step(state);
    toStartTick(state);
    step(state);
    const job = state.jobs.flight.find((j) => j.kind === "assignment");
    const start = job?.start as number;
    expect(PARTS).toBe(4);
    expect(job?.land).toBe(start + LAND - PARTS + 1);
    // The output it lands, worked out on the side from the same copy, and every segment it gives a volume.
    const whole = cloneState(state);
    whole.jobs = { ...whole.jobs, flight: [] };
    applyAssignment(whole, runAssignment(assignmentInput(state, assignmentPeriods(start))));
    const full = morning(whole);
    const old = morning(state);
    const changed = [...full.keys()].filter((seg) => full[seg] !== old[seg]);
    for (let r = 0; r < PARTS; r++) expect(changed.some((seg) => seg % PARTS === r), `segments of part ${r}`).toBe(true);
    while (state.tick < start + LAND - PARTS + 1) step(state);
    expect(morning(state)).toEqual(old);
    const oldFrom = state.traffic.from;
    for (let part = 0; part < PARTS; part++) {
      expect(state.tick).toBe(start + LAND - PARTS + 1 + part);
      step(state);
      // Each part a tick, as the job started: the ids of the parts landed read the new figures, the rest the old, and `from` moves on the last.
      const now = morning(state);
      for (const seg of changed) expect(now[seg], `segment ${seg} after part ${part}`).toBe(seg % PARTS <= part ? full[seg] : old[seg]);
      expect(state.traffic.from).toBe(part < PARTS - 1 ? oldFrom : start);
      expect(state.jobs.flight.some((j) => j.kind === "assignment"), `in flight after part ${part}`).toBe(part < PARTS - 1);
    }
    expect(state.traffic.volume).toEqual(whole.traffic.volume);
    expect(state.traffic.time).toEqual(whole.traffic.time);
    // The road noise and congestion it caught up with part by part are those built afresh.
    const sets = roadNoiseSets(state);
    expect(sets.kept).toEqual(sets.fresh);
  });

  it("gives the same city saved and loaded on any tick of its landing, and its road noise caught up part by part is the one built afresh (#592)", () => {
    const base = cloneState(town);
    while (!assignmentRoutes(base.tick, MORNING) || base.tick % DAY > START) step(base);
    toStartTick(base);
    step(base);
    const start = base.tick - 1;
    while (base.tick < start + LAND - PARTS) step(base);
    const live = cloneState(base);
    const ticks = PARTS + 2;
    for (let k = 0; k < ticks; k++) {
      step(live);
      // Land value read on every tick, as the tax sweep does on a city with homes.
      const sets = roadNoiseSets(live);
      expect(sets.kept, `tick ${live.tick}`).toEqual(sets.fresh);
    }
    for (let at = 0; at <= ticks; at++) {
      const saved = cloneState(base);
      for (let k = 0; k < at; k++) step(saved);
      const loaded = deserialize(serialize(saved)).state;
      for (let k = at; k < ticks; k++) step(loaded);
      expect(hashState(loaded), `saved after ${at} steps`).toBe(hashState(live));
    }
  });

  it("refuses a save with figures from no job unless an assignment is part way through landing (#592)", () => {
    const base = cloneState(town);
    while (!assignmentRoutes(base.tick, MORNING) || base.tick % DAY > START) step(base);
    toStartTick(base);
    step(base);
    const job = base.jobs.flight.find((j) => j.kind === "assignment") as NonNullable<(typeof base.jobs.flight)[number]>;
    // As a city's first landing leaves it part way: the parts in the arrays, no job's start in `from` yet, no zones' figures.
    const noJob = (state: SimState): SimState => ({ ...state, traffic: { ...state.traffic, from: -1, periodFrom: new Float64Array(P).fill(-1), shopTrips: new Float64Array(0), shopWorkers: new Float64Array(0), freightCongested: new Float64Array(0), freightFree: new Float64Array(0), trade: new Float64Array(0), tradeTotals: new Float64Array(0), modeTrips: new Float64Array(0) } });
    while (base.tick < job.land + 1) step(base);
    expect(() => deserialize(serialize(noJob(base)))).not.toThrow();
    // Before the land tick's step, or with no job, figures from no job are damage.
    const before = cloneState(base);
    before.tick = job.land;
    expect(() => deserialize(serialize(noJob(before)))).toThrow(/figures from no job/);
    expect(() => deserialize(serialize(noJob({ ...base, jobs: { ...base.jobs, flight: [] } })))).toThrow(/figures from no job/);
  });

  it("lands nothing on a segment changed between a job's start and land ticks, nor on one that took its id", () => {
    const state = cloneState(town);
    untilPeriodLanded(state, MORNING);
    // Two busy streets in the grid: one split by a new street onto its middle, one bulldozed.
    const r = state.roads;
    const busy = [...morning(state).entries()].filter(([seg, v]) => v > 0 && (r.segFlags[seg] ?? 0) === 1).sort((p, q) => (q[1] as number) - (p[1] as number));
    const ends = (seg: number) => ({ a: r.segA[seg] ?? 0, b: r.segB[seg] ?? 0 });
    const split = busy.map(([seg]) => seg).find((seg) => (r.segLength[seg] ?? 0) > 60) as number;
    const gone = busy.map(([seg]) => seg).find((seg) => seg !== split && ends(seg).a !== ends(split).a && ends(seg).b !== ends(split).b && ends(seg).a !== ends(split).b && ends(seg).b !== ends(split).a) as number;
    const kept = busy.map(([seg]) => seg).find((seg) => seg !== split && seg !== gone) as number;
    expect([split, gone, kept].every((s) => s !== undefined)).toBe(true);
    // The morning peak's next job: the one that moves the morning figures.
    while (!assignmentRoutes(state.tick, MORNING) || state.tick % DAY > START) step(state);
    const keptBefore = trafficRoadVolume(state, kept, MORNING);

    toStartTick(state);
    step(state);
    const job = state.jobs.flight.find((j) => j.kind === "assignment");
    expect(job).toBeDefined();
    expect(assignmentRoutes(job?.start ?? 0, MORNING)).toBe(true);
    // Between start and land: a street from off the grid onto the split segment's middle, and the bulldozer.
    const sa = { x: r.nodeX[ends(split).a] ?? 0, z: r.nodeZ[ends(split).a] ?? 0 };
    const sb = { x: r.nodeX[ends(split).b] ?? 0, z: r.nodeZ[ends(split).b] ?? 0 };
    const mid = { x: (sa.x + sb.x) / 2, z: (sa.z + sb.z) / 2 };
    const across = sa.x === sb.x ? { x: mid.x + 30, z: mid.z } : { x: mid.x, z: mid.z + 30 };
    send(state, "BuildRoad", { from: across, to: mid, type: "street" });
    // The split's first piece took the old id back.
    expect(isSegment(r, split)).toBe(true);
    expect(trafficStamp(state.traffic, split)).toBe(state.tick - 1);
    const ga = ends(gone);
    // The bulldozer pays for the buildings along it: since M5.7-05 the town's industry grows other lots, so it can cost more than the town holds.
    fundCity(state, state.budget.treasury + 100_000_000);
    send(state, "BulldozeRoad", { segments: [gone], ends: [[r.nodeX[ga.a], r.nodeZ[ga.a], r.nodeX[ga.b], r.nodeZ[ga.b]]], types: ["street"] });
    expect(isSegment(r, gone)).toBe(false);
    // Before the land tick, the changed segment reads empty at free-flow, whatever the arrays still hold for its id.
    expect(trafficRoadVolume(state, split, MORNING)).toBe(0);
    expect(state.tick).toBeLessThan(job?.land as number);
    while (state.tick <= (job?.start as number) + LAND) step(state);
    expect(state.traffic.from).toBe(job?.start);
    // After the land tick: the new piece on the old id is empty at its free-flow time, and so is what the arrays hold for it.
    expect(trafficRoadVolume(state, split, MORNING)).toBe(0);
    for (let p = 0; p < P; p++) {
      for (let dir = 0; dir < TRAFFIC_DIRECTIONS; dir++) {
        expect(state.traffic.volume[trafficIndex(split, p, dir)]).toBe(0);
        expect(state.traffic.time[trafficIndex(split, p, dir)]).toBe(freeFlowTime(state.roads, split, true));
        expect(state.traffic.volume[trafficIndex(gone, p, dir)] ?? 0).toBe(0);
      }
    }
    expect(trafficTime(state, split, MORNING, FORWARD)).toBe(freeFlowTime(state.roads, split, true));
    // A segment nobody touched got the job's volume.
    expect(trafficRoadVolume(state, kept, MORNING)).toBeGreaterThan(0);
    expect(trafficRoadVolume(state, kept, MORNING)).not.toBe(keptBefore);
    // The next job, started after the change, gives the new piece its first blend.
    untilPeriodLanded(state, MORNING);
    expect(trafficRoadVolume(state, split, MORNING)).toBeGreaterThan(0);
  });

  it("gives the same city run inline, with a slow worker and through a save between start and land", () => {
    const base = cloneState(town);
    toStartTick(base);
    const inline = cloneState(base);
    // A runner that holds every input and only runs it when its land tick asks: the latest a worker can be.
    const held = new Map<number, JobData>();
    const late: JobRunner = { start: (job, input) => void held.set(job.id, input), take: (job) => runJob(job.kind, held.get(job.id) as JobData) };
    const slow = cloneState(base);
    const saved = cloneState(base);
    for (let k = 0; k < 2 * DAY; k++) {
      step(inline);
      step(slow, undefined, late);
      step(saved);
      expect(hashState(slow), `tick ${inline.tick}`).toBe(hashState(inline));
      expect(hashState(saved)).toBe(hashState(inline));
      // Save and load between the first job's start and land ticks.
      if (saved.tick === base.tick + LAND / 2) {
        const loaded = deserialize(serialize(saved)).state;
        expect(hashState(loaded)).toBe(hashState(saved));
        Object.assign(saved, loaded);
      }
    }
    expect(inline.traffic.from).toBeGreaterThan(base.tick - 1);
  });

  it("gives the same next job after a save and load between two jobs as a run that never saved (#478)", () => {
    // Nothing is kept from one job to the next but state: a host that has
    // just loaded the city routes exactly as one that has run every job.
    const state = cloneState(town);
    untilLanded(state);
    expect(state.jobs.flight.some((j) => j.kind === "assignment")).toBe(false);
    const loaded = deserialize(serialize(state)).state;
    expect(hashState(loaded)).toBe(hashState(state));
    toStartTick(state);
    toStartTick(loaded);
    const a = runAssignment(assignmentInput(state));
    const b = runAssignment(assignmentInput(loaded));
    for (const key of ["start", "volume", "freight", "time", "routed"] as const) expect(Buffer.from(b[key].buffer).equals(Buffer.from(a[key].buffer)), key).toBe(true);
    untilLanded(state);
    untilLanded(loaded);
    expect(hashState(loaded)).toBe(hashState(state));
  });

  it("replays to the same state hash, volumes and stamps included", () => {
    // A city saved as the run begins, then three game days with roads built
    // and bulldozed on them, replayed from the save.
    const start = cloneState(town);
    const live = cloneState(town);
    const logFrom = live.log.length;
    const corner = { x: GATE.x + 2 * SPACING, z: GATE.z + 4 * SPACING };
    for (let k = 0; k < 3 * DAY; k++) {
      if (k === START + 3) queue(live, "BuildRoad", { from: corner, to: { x: corner.x + 120, z: corner.z + 60 }, type: "street" });
      step(live);
    }
    expect(live.traffic.from).toBeGreaterThan(start.tick);
    const replayed = replayFrom(start, live.log.slice(logFrom), live.tick);
    expect(hashState(replayed)).toBe(hashState(live));
    expect(replayed.traffic.stamp).toEqual(live.traffic.stamp);
    expect(replayed.traffic.volume).toEqual(live.traffic.volume);
  });

  it("gives the same output from the same input on every run", () => {
    const state = cloneState(town);
    const input = assignmentInput(state);
    const a = runAssignment(input);
    const b = runAssignment(assignmentInput(state));
    for (const key of ["volume", "freight", "time", "routed"] as const) expect(Buffer.from(a[key].buffer).equals(Buffer.from(b[key].buffer))).toBe(true);
    // The freight part is kept apart and never more than the whole.
    for (let i = 0; i < a.volume.length; i++) expect(a.freight[i] as number).toBeLessThanOrEqual((a.volume[i] as number) + 1e-9);
    expect(a.freight.some((v) => v > 0)).toBe(true);
  });
});

describe("routing long trips by group (#478)", () => {
  it("loads every pair on the route pairRoute gives it, near and long, outside connections included", () => {
    const state = cloneState(town);
    const work = prepareAssignment(assignmentInput(state, [MORNING]));
    const { cars: pass } = passOf(work);
    const cost = passCosts(work);
    const turn = passTurns(work);
    const expected = new Float64Array(pass.length);
    let near = 0;
    let long = 0;
    let imports = 0;
    // Freight's rows go on past the zones', for its imports from the outside connections.
    for (let o = 0; o < work.table.freight.first.length - 1; o++) {
      const cars = new Map<number, number>();
      for (const c of TRIP_CLASSES) {
        const t = work.table[c];
        // A truck loads as `CARS_PER_TRUCK` cars (M5.7-08).
        const worth = c === "freight" ? CARS_PER_TRUCK : 1;
        for (let i = t.first[o] ?? 0; i < (t.first[o + 1] ?? 0); i++) cars.set(t.to[i] ?? 0, (cars.get(t.to[i] ?? 0) ?? 0) + worth * (t.cars[i * P + MORNING] ?? 0));
      }
      for (const [d, c] of cars) {
        if (d === o || c === 0) continue;
        if (o >= OUTSIDE_DESTINATION) imports++;
        else if (nearTrip(work, o, d)) near++;
        else long++;
        // Each segment in the direction the route drives it (#568): from the node before it.
        const route = pairRoute(work, cost, o, d, turn);
        route?.segments.forEach((seg, i) => {
          const e = 2 * seg + (route.nodes[i] === state.roads.segA[seg] ? 0 : 1);
          expected[e] = (expected[e] ?? 0) + c;
        });
      }
    }
    // Both kinds are in the town: its own streets near, the outside connection's stub long.
    expect(near).toBeGreaterThan(0);
    expect(long).toBeGreaterThan(0);
    expect(imports).toBeGreaterThan(0);
    // Trips inside one zone go on its own streets, apart from any route: take them out of the pass.
    const inside = new Float64Array(pass.length);
    for (let o = 0; o < TRAFFIC_ZONES; o++) {
      let c = 0;
      for (const cl of TRIP_CLASSES) {
        const t = work.table[cl];
        const worth = cl === "freight" ? CARS_PER_TRUCK : 1;
        for (let i = t.first[o] ?? 0; i < (t.first[o + 1] ?? 0); i++) if (t.to[i] === o) c += worth * (t.cars[i * P + MORNING] ?? 0);
      }
      // Half each way on a two-way street, all A to B on a one-way.
      for (let k = work.ownFirst[o] ?? 0; k < (work.ownFirst[o + 1] ?? 0); k++) {
        const seg = work.ownSeg[k] ?? 0;
        const share = c * (work.ownShare[k] ?? 0);
        if (ROAD_TYPES[state.roads.segType[seg] ?? 0]?.oneWay) inside[2 * seg] = (inside[2 * seg] ?? 0) + share;
        else for (let e = 2 * seg; e < 2 * seg + 2; e++) inside[e] = (inside[e] ?? 0) + share * 0.5;
      }
    }
    // The pass is by edge, `2 * seg` from A to B and `2 * seg + 1` back.
    expect(pass.length % 2).toBe(0);
    for (let e = 0; e < pass.length; e++) expect((pass[e] ?? 0) - (inside[e] ?? 0), `edge ${e}`).toBeCloseTo(expected[e] ?? 0, 6);
  });

  it("loads an import onto the connection's stub inbound and an export outbound (M5.7-07)", () => {
    const state = cloneState(town);
    const r = state.roads;
    const work = prepareAssignment(assignmentInput(state, [MORNING]));
    const o = work.zones.buildingZone.find((z, id) => z >= 0 && (state.buildings.flags[id] ?? 0) !== 0) as number;
    // The north connection, whose stub the town's street starts from.
    const c = state.connections.reduce((best, n, k) => (Math.hypot((r.nodeX[n] ?? 0) - STUB.x, (r.nodeZ[n] ?? 0) - STUB.z) < Math.hypot((r.nodeX[state.connections[best] ?? 0] ?? 0) - STUB.x, (r.nodeZ[state.connections[best] ?? 0] ?? 0) - STUB.z) ? k : best), 0);
    const node = state.connections[c] ?? -1;
    const stub = [...Array(r.segFlags.length).keys()].find((s) => isSegment(r, s) && (r.segA[s] === node || r.segB[s] === node)) ?? -1;
    expect(stub).toBeGreaterThanOrEqual(0);
    // By edge, `2 * seg + dir`: away from the connection's node is in.
    const inward = 2 * stub + (r.segA[stub] === node ? 0 : 1);
    const outward = 2 * stub + (r.segA[stub] === node ? 1 : 0);
    /** The freight table holding one pair, `loads` thousandths in every period. */
    const one = (from: number, to: number, loads: number): typeof work.table => {
      const rows = TRAFFIC_ZONES + state.connections.length;
      const first = new Int32Array(rows + 1);
      for (let z = from + 1; z <= rows; z++) first[z] = 1;
      const none = { first: new Int32Array(TRAFFIC_ZONES + 1), to: new Int32Array(0), cars: new Uint32Array(0) };
      return { commute: none, shopping: none, freight: { first, to: Int32Array.of(to), cars: new Uint32Array(P).fill(loads) }, freightMaterials: Uint32Array.of(0), droppedCars: new Float64Array(3), unservedCars: new Float64Array(3), walking: noWalking() };
    };
    work.table = one(OUTSIDE_DESTINATION + c, o, 7000);
    const imported = passOf(work).freight;
    expect(imported[inward]).toBe(7000);
    expect(imported[outward]).toBe(0);
    // The zone that receives it times it: its delay reads inbound freight.
    expect(work.output.freightFree[o]).toBeGreaterThan(0);
    work.table = one(o, OUTSIDE_DESTINATION + c, 5000);
    const exported = passOf(work).freight;
    expect(exported[outward]).toBe(5000);
    expect(exported[inward]).toBe(0);
  });

  it("loads a truck as two cars: a road of trucks fills at half the trips a road of cars does, and the freight figure still counts trucks (M5.7-08)", () => {
    expect(CARS_PER_TRUCK).toBe(2);
    const state = cloneState(town);
    const o = prepareAssignment(assignmentInput(state, [MORNING])).zones.buildingZone.find((z, id) => z >= 0 && (state.buildings.flags[id] ?? 0) !== 0) as number;
    const r = state.roads;
    // The north connection, whose stub the town's street starts from.
    const c = state.connections.reduce((best, n, k) => (Math.hypot((r.nodeX[n] ?? 0) - STUB.x, (r.nodeZ[n] ?? 0) - STUB.z) < Math.hypot((r.nodeX[state.connections[best] ?? 0] ?? 0) - STUB.x, (r.nodeZ[state.connections[best] ?? 0] ?? 0) - STUB.z) ? k : best), 0);
    /** A table of one pair from zone `o` out through connection `c`, `loads` thousandths in every period, as commutes or as freight. */
    const one = (kind: "commute" | "freight", loads: number) => {
      const rows = TRAFFIC_ZONES + state.connections.length;
      const first = new Int32Array(rows + 1);
      for (let z = o + 1; z <= rows; z++) first[z] = 1;
      const none = { first: new Int32Array(rows + 1), to: new Int32Array(0), cars: new Uint32Array(0) };
      const pair = { first, to: Int32Array.of(OUTSIDE_DESTINATION + c), cars: new Uint32Array(P).fill(loads) };
      return { commute: kind === "commute" ? pair : none, shopping: none, freight: kind === "freight" ? pair : none, freightMaterials: Uint32Array.of(0), droppedCars: new Float64Array(3), unservedCars: new Float64Array(3), walking: noWalking() };
    };
    /** The pass and the blended figures of a table, from the town's own volumes. */
    const routed = (kind: "commute" | "freight", loads: number) => {
      const work = prepareAssignment(assignmentInput(state, [MORNING]));
      work.table = one(kind, loads);
      const pass = passOf(work);
      blendPeriod(work, 0, pass.cars, pass.freight);
      return { pass, output: work.output, work };
    };
    const cars = routed("commute", 4000_000);
    const trucks = routed("freight", 2000_000);
    // The route out loads the same cars' worth, and so the same volume and times, at half the trips.
    const loaded = [...cars.pass.cars.keys()].filter((e) => (cars.pass.cars[e] ?? 0) > 0);
    expect(loaded.length).toBeGreaterThan(0);
    expect([...trucks.pass.cars]).toEqual([...cars.pass.cars]);
    expect([...trucks.output.volume]).toEqual([...cars.output.volume]);
    expect([...trucks.output.time]).toEqual([...cars.output.time]);
    // The freight part counts trucks, one each, not the cars' worth they take.
    for (const e of loaded) {
      expect(trucks.pass.freight[e]).toBe(2000_000);
      expect(cars.pass.freight[e]).toBe(0);
    }
    // A road the trucks fill past capacity is one the same number of cars only half fills.
    const half = routed("commute", 2000_000);
    for (const e of loaded) expect(half.pass.cars[e]).toBe((trucks.pass.cars[e] ?? 0) / 2);
    // The blended figures from the same volumes before: the volume in cars' worth alike, the freight in trucks, a blend share of 2,000 more, at the share the period's age gives (#952).
    const share = blendShareOf(cars.work.input.blendAge[0] as number);
    for (const e of loaded) {
      const i = figureIndex(e >> 1, 0, e & 1, 1);
      expect(trucks.output.volume[i]).toBe(cars.output.volume[i]);
      expect((trucks.output.freight[i] ?? 0) - (cars.output.freight[i] ?? 0)).toBeCloseTo(share * 2000, 6);
    }
  });

  it("starts a long trip's route at its own zone and ends it at its destination", () => {
    const state = cloneState(town);
    const work = prepareAssignment(assignmentInput(state, [MORNING]));
    const r = state.roads;
    // A commute out through the stub: from a zone of the town to the outside connection.
    const o = work.zones.buildingZone.find((z, id) => z >= 0 && (state.buildings.flags[id] ?? 0) !== 0) as number;
    // The north connection, whose stub the town's street starts from.
    const north = state.connections.reduce((best, node, c) => (Math.hypot((r.nodeX[node] ?? 0) - STUB.x, (r.nodeZ[node] ?? 0) - STUB.z) < Math.hypot((r.nodeX[state.connections[best] ?? 0] ?? 0) - STUB.x, (r.nodeZ[state.connections[best] ?? 0] ?? 0) - STUB.z) ? c : best), 0);
    const d = OUTSIDE_DESTINATION + north;
    expect(nearTrip(work, o, d)).toBe(false);
    const route = pairRoute(work, passCosts(work), o, d, passTurns(work))?.segments ?? [];
    expect(route.length).toBeGreaterThan(0);
    // Each segment follows the last, from one of the origin's joins to the connection's node.
    const joins = new Set(zoneJoins(work.zones, o).map((j) => j.node));
    let at = [r.segA[route[0] as number], r.segB[route[0] as number]].find((n) => joins.has(n as number)) as number;
    expect(at).toBeDefined();
    for (const seg of route) {
      expect([r.segA[seg], r.segB[seg]]).toContain(at);
      at = (r.segA[seg] === at ? r.segB[seg] : r.segA[seg]) as number;
    }
    expect(at).toBe(state.connections[north]);
  });
});
