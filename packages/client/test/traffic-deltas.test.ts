// M5-13: the traffic in the protocol and the mirror. The same SimHost the
// worker runs, over an in-memory transport, on a street the grower has
// built: roads built and bulldozed as assignments land, and the mirror's
// copy level with the sim's after every delta.
import { describe, expect, it } from "vitest";
import { TRAFFIC_BALANCE, hashMirrored, type FromSimMessage, type SimState } from "@city-council/sim";
import { command, trafficTown, withAssignment } from "./traffic-town";
import { SimHost } from "../src/protocol/host";
import { SimMirror } from "../src/protocol/mirror";
import { memoryTransportPair } from "../src/protocol/transport";

const DAY = 100;
const START = TRAFFIC_BALANCE.assignment.startTick.value;
const LAND = TRAFFIC_BALANCE.assignment.landAfterTicks.value;

/** The live segment built last. */
function newest(state: SimState): number {
  let best = -1;
  for (let seg = 0; seg < state.roads.segFlags.length; seg++) {
    if (((state.roads.segFlags[seg] ?? 0) & 1) === 0) continue;
    if (best === -1 || (state.roads.segOrder[seg] ?? 0) > (state.roads.segOrder[best] ?? 0)) best = seg;
  }
  return best;
}

describe("traffic in deltas (#477)", () => {
  it("keeps the mirror's stamps, volumes and times level with the sim's as roads change and assignments land", () => withAssignment(() => {
    const seq = { n: 0 };
    const state = trafficTown(seq);
    const pair = memoryTransportPair();
    const received: FromSimMessage[] = [];
    pair.client.onMessage((m) => void received.push(m));
    const host = new SimHost(state, pair.host, () => 0);
    host.hold();
    const mirror = new SimMirror(pair.client, "p1");
    const copy = (): SimState => mirror.state as SimState;
    expect(hashMirrored(copy())).toBe(hashMirrored(state));

    let landed = 0;
    let parts = 0;
    let stamped = 0;
    for (let day = 0; day < 3; day++) {
      for (let t = 0; t < DAY; t++) {
        const tickOfDay = state.tick % DAY;
        // A street built between a job's start and land, and bulldozed after it lands, the next game day since #478 moved the land tick there.
        if (tickOfDay === START + 5) command(state, "BuildRoad", { from: { x: 5592 + 384, z: 960 }, to: { x: 5592 + 480, z: 960 + 8 * day }, type: "street" }, seq);
        if (day > 0 && tickOfDay === (START + LAND + 5) % DAY) {
          const seg = newest(state);
          const r = state.roads;
          const a = r.segA[seg] ?? 0;
          const b = r.segB[seg] ?? 0;
          command(state, "BulldozeRoad", { segments: [seg], ends: [[r.nodeX[a], r.nodeZ[a], r.nodeX[b], r.nodeZ[b]]], types: ["street"] }, seq);
        }
        const before = state.traffic;
        host.advance(1);
        const delta = received.at(-1);
        if (delta?.type === "delta" && (delta.traffic?.landed || delta.traffic?.parts)) landed++;
        // A part goes alone, its segments' figures only (#592), and is written into the mirror's arrays.
        const p = delta?.type === "delta" ? delta.traffic?.parts : undefined;
        if (p) {
          parts++;
          expect(Array.from(p.landed)).toHaveLength(1);
          expect(p.volume.length).toBeLessThan(state.traffic.volume.length);
          expect(copy().traffic.volume).toEqual(state.traffic.volume);
        }
        if (delta?.type === "delta" && delta.traffic && delta.traffic.stampIds.length > 0) stamped++;
        // A delta carries traffic exactly when it changed: a command stamped a segment, or a part of a landing (#592) wrote figures.
        const changed = state.traffic !== before;
        expect(delta?.type === "delta" && delta.traffic !== undefined, `tick ${state.tick}`).toBe(changed);
        expect(hashMirrored(copy()), `tick ${state.tick}`).toBe(hashMirrored(state));
      }
    }
    // Each of the three landings, a part a tick (#592).
    expect(landed).toBe(3 * TRAFFIC_BALANCE.assignment.landTicks.value);
    // All but the parts that made the arrays new, the first landing's first part among them.
    expect(parts).toBeGreaterThanOrEqual(2 * TRAFFIC_BALANCE.assignment.landTicks.value);
    expect(stamped).toBeGreaterThanOrEqual(3);
    expect(copy().traffic.volume).toEqual(state.traffic.volume);
    expect(state.traffic.volume.some((v) => v > 0)).toBe(true);
  }));
});
