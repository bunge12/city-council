// M5-25 (#489): the trip queries through the protocol. The same SimHost the
// worker runs, over an in-memory transport, on the traffic town once an
// assignment has landed: `assignedRoute` on the mirror's copy gives the
// sim's routes, and the two questions the mirror asks come back as the
// sim's own answers, without changing the state.
import { describe, expect, it } from "vitest";
import { AssignedRoutes, OUTSIDE_DESTINATION, TRAFFIC_BALANCE, buildingFreightDelay, buildingIdLimit, hashMirrored, hashState, homeCommute, isBuilding, segmentTrips, tripPops, tripPopsMany, type SimState } from "@city-council/sim";
import { trafficTown } from "./traffic-town";
import { SimHost } from "../src/protocol/host";
import { SimMirror } from "../src/protocol/mirror";
import { memoryTransportPair } from "../src/protocol/transport";

const DAY = 100;
const PERIODS = 4;

describe("asking about assigned trips (#489)", () => {
  it("routes on the mirror as in the sim, and answers the mirror's questions as the sim does", async () => {
    // The daily job ships off until #478: on for the whole test, awaits included.
    const was = TRAFFIC_BALANCE.assignment.enabled;
    TRAFFIC_BALANCE.assignment.enabled = true;
    try {
      await askAboutTrips();
    } finally {
      TRAFFIC_BALANCE.assignment.enabled = was;
    }
  });
});

async function askAboutTrips(): Promise<void> {
  const state = trafficTown();
  const pair = memoryTransportPair();
  const host = new SimHost(state, pair.host, () => 0);
  host.hold();
  const mirror = new SimMirror(pair.client, "p1");
  const copy = (): SimState => mirror.state as SimState;
  for (let t = 0; t < DAY && state.traffic.from < 0; t++) host.advance(1);
  expect(state.traffic.from).toBeGreaterThanOrEqual(0);
  expect(hashMirrored(copy())).toBe(hashMirrored(state));

  // Every pair crossing any road, from the sim's answers.
  const pairs = new Map<string, [number, number, number]>();
  const loaded: number[] = [];
  for (let seg = 0; seg < state.roads.segFlags.length; seg++) {
    for (let period = 0; period < PERIODS; period++) {
      const answer = segmentTrips(state, seg, period);
      if (!answer.ok) continue;
      if (period === 0 && answer.cars.some((c) => c > 0)) loaded.push(seg);
      answer.origin.forEach((o, i) => {
        const d = answer.destination[i] ?? 0;
        if (o !== d) pairs.set(`${o}:${d}:${period}`, [o, d, period]);
      });
    }
  }
  expect(pairs.size).toBeGreaterThan(0);
  expect(loaded.length).toBeGreaterThan(0);
  // Imports start at an outside connection (M5.7-07): the copy routes them as the sim does too.
  expect([...pairs.values()].some(([o]) => o >= OUTSIDE_DESTINATION), "an import").toBe(true);
  const inSim = new AssignedRoutes(state);
  const onMirror = new AssignedRoutes(copy());
  for (const [o, d, period] of pairs.values()) {
    const route = inSim.route(o, d, period);
    expect(route, `${o} to ${d}`).not.toBeNull();
    expect(onMirror.route(o, d, period), `${o} to ${d} in period ${period}`).toEqual(route);
  }

  // The questions, through the protocol.
  const before = hashState(state);
  const seg = loaded[0] ?? 0;
  const trips = await mirror.segmentTrips(seg, 0);
  expect(trips).toEqual({ tick: state.tick, result: segmentTrips(state, seg, 0) });
  const [o, d] = [...pairs.values()].find(([, dest]) => dest < OUTSIDE_DESTINATION) ?? [0, 0];
  const pops = await mirror.tripPops(o, d, 0, 3);
  expect(pops).toEqual({ tick: state.tick, result: tripPops(state, o, d, 0, 3) });
  expect(await mirror.tripPops(o, d, 0, 0)).toMatchObject({ result: { ok: false } });
  // Many pairs in one question (#541), a refusal among them.
  const listed: [number, number][] = [...[...pairs.values()].slice(0, 6).map(([po, pd]): [number, number] => [po, pd]), [-1, 0]];
  const many = await mirror.tripPopsMany(listed, 0, 3);
  expect(many).toEqual({ tick: state.tick, result: tripPopsMany(state, listed, 0, 3) });
  expect(many.result.ok && many.result.pairs[0]).toEqual(tripPops(state, listed[0]?.[0] ?? 0, listed[0]?.[1] ?? 0, 0, 3));
  expect(await mirror.segmentTrips(-1, 0)).toMatchObject({ result: { ok: false } });
  expect(await mirror.segmentTrips(seg, 1.5)).toMatchObject({ result: { ok: false } });
  // A home's commute (#485), asked of the sim, which holds the pops, for every building; and a refusal.
  const ids = Array.from({ length: buildingIdLimit(state.buildings) }, (_, id) => id).filter((id) => isBuilding(state.buildings, id));
  for (const id of ids) expect(await mirror.homeCommute(id)).toEqual({ tick: state.tick, result: homeCommute(state, id) });
  expect(ids.some((id) => { const c = homeCommute(state, id); return c.ok && c.workers > 0; })).toBe(true);
  expect(await mirror.homeCommute(-1)).toMatchObject({ result: { ok: false } });
  // A building's freight delay is read from the copy, as the sim reads it.
  for (const id of ids) expect(mirror.buildingFreightDelay(id)).toBe(buildingFreightDelay(state, id));
  expect(hashState(state)).toBe(before);

  // A question lost before the host listened is answered, with a refusal, when the next snapshot comes, rather than left waiting.
  const held = memoryTransportPair();
  const late = new SimMirror(held.client, "p1");
  const unanswered = late.segmentTrips(seg, 0);
  new SimHost(state, held.host, () => 0).hold();
  late.requestSnapshot();
  expect(await unanswered).toMatchObject({ result: { ok: false, reason: expect.stringMatching(/ask again/) } });
  host.advance(1);
  expect(hashMirrored(copy())).toBe(hashMirrored(state));
}

describe("the host keeps segmentTrips answers (M5 review, #652)", () => {
  it("answers a segment asked again from what it kept, until the period is routed again or a road changes", async () => {
    const state = trafficTown();
    const pair = memoryTransportPair();
    const host = new SimHost(state, pair.host, () => 0);
    host.hold();
    const mirror = new SimMirror(pair.client, "p1");
    const was = TRAFFIC_BALANCE.assignment.enabled;
    TRAFFIC_BALANCE.assignment.enabled = true;
    try {
      for (let t = 0; t < DAY && state.traffic.from < 0; t++) host.advance(1);
      let seg = -1;
      for (let s = 0; s < state.roads.segFlags.length && seg < 0; s++) {
        const a = segmentTrips(state, s, 0);
        if (a.ok && a.cars.length > 0) seg = s;
      }
      expect(seg).toBeGreaterThanOrEqual(0);
      const first = await mirror.segmentTrips(seg, 0);
      const worked = host.segmentTripsWorked;
      // Asked again, with the routes and roads as they were: the kept answer, which is the sim's.
      const again = await mirror.segmentTrips(seg, 0);
      expect(host.segmentTripsWorked).toBe(worked);
      expect(again.result).toEqual(first.result);
      expect(again.result).toEqual(segmentTrips(state, seg, 0));
      // Another period is its own question.
      await mirror.segmentTrips(seg, 1);
      expect(host.segmentTripsWorked).toBe(worked + 1);
      // Once the morning peak is routed again, worked out anew.
      const from = state.traffic.periodFrom[0];
      for (let t = 0; t < 2 * DAY && state.traffic.periodFrom[0] === from; t++) host.advance(1);
      expect(state.traffic.periodFrom[0]).not.toBe(from);
      expect((await mirror.segmentTrips(seg, 0)).result).toEqual(segmentTrips(state, seg, 0));
      expect(host.segmentTripsWorked).toBe(worked + 2);
      // A road built: worked out anew.
      const sent = mirror.sendCommand("BuildRoad", { from: { x: 5592 + 384, z: 960 }, to: { x: 5592 + 384, z: 1200 }, type: "street" });
      host.advance(1);
      expect(await sent).toMatchObject({ ok: true });
      expect((await mirror.segmentTrips(seg, 0)).result).toEqual(segmentTrips(state, seg, 0));
      expect(host.segmentTripsWorked).toBe(worked + 3);
    } finally {
      TRAFFIC_BALANCE.assignment.enabled = was;
    }
  });
});
