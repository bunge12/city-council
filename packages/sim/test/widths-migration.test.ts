// M5.6-01 (#812): a city saved before the new road widths opens at them.
//
// A grid town is grown with every road type at its width from before
// M5.6, saved as version 50, then opened by this build. Its streets are now
// 12 m wide, its lots moved out with them, and the buildings the wider
// streets left no room for are gone, with their people looking for homes
// and no grievance against the city.

import { describe, expect, it } from "vitest";
import { buildingIdLimit, cellAt, createState, deserialize, isBuilding, popCount, ROAD_TYPES, serialize, step, submit, type SimState } from "../src/index";
import { buildingSlots, lotStands } from "../src/buildings/where";
import { DISPLACED_BY_NONE, NO_HOME } from "../src/pops/pops";
import { FULL_DEMAND, holdDemand } from "./demand-helper";

/** Every road type's width before M5.6, in metres. */
const OLD_WIDTHS: Readonly<Record<string, number>> = { street: 10, avenue: 18, oneWay: 8, highway: 30, highwayRamp: 8 };

/** Runs `body` with every road type at its width from before M5.6. */
function atOldWidths<T>(body: () => T): T {
  const was = ROAD_TYPES.map((t) => t.width);
  for (const type of ROAD_TYPES) (type as { width: number }).width = OLD_WIDTHS[type.id] as number;
  try {
    return body();
  } finally {
    ROAD_TYPES.forEach((type, i) => ((type as { width: number }).width = was[i] as number));
  }
}

const SEED = 2026;
/** Seed 2026's north connection's stub, above flat, dry ground. */
const STUB = { x: 5592, z: 200 };
const GATE = { x: 5592, z: 960 };
/**
 * Grid lines 90 m apart: before M5.6, blocks 80 m between 10 m streets. The
 * strip that claims its ground first takes 48 m of a block, 6 cells, and
 * leaves the other 32 m, 4 cells. At 12 m streets the block is 78 m, and the
 * other strip has 3 cells: a lot 4 deep there loses its ground.
 */
const SPACING = 90;
const BLOCKS = 3;
const DAY = 100;

let seq = 0;
function send(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
  step(state);
  while (state.pending.length > 0) step(state);
}

/** A 3 by 3 street grid of houses, grown for 40 days at the old widths and saved as version 50. */
function oldSave(): { bytes: Uint8Array; buildings: number; people: number } {
  return atOldWidths(() =>
    holdDemand(FULL_DEMAND, () => {
      const state = createState(SEED);
      send(state, "BuildRoad", { from: STUB, to: GATE, type: "street" });
      const x = GATE.x - (BLOCKS / 2) * SPACING;
      const z = GATE.z;
      send(state, "BuildRoadGrid", {
        origin: { x, z },
        along: { x: x + BLOCKS * SPACING, z },
        across: { x, z: z + BLOCKS * SPACING },
        depth: SPACING - 10,
        width: SPACING - 10,
        type: "street",
      });
      for (let i = 0; i < BLOCKS; i++) {
        for (let j = 0; j < BLOCKS; j++) {
          const mid = z + j * SPACING + SPACING / 2;
          send(state, "ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: x + i * SPACING + 3, z: mid }, to: { x: x + (i + 1) * SPACING - 3, z: mid }, width: SPACING - 6 }] });
        }
      }
      while (state.tick < 40 * DAY) step(state);
      let buildings = 0;
      for (let id = 0; id < buildingIdLimit(state.buildings); id++) if (isBuilding(state.buildings, id)) buildings++;
      return { bytes: serialize({ ...state, version: 50 }), buildings, people: popCount(state.pops) };
    }),
  );
}


describe("opening a version 50 save at the new road widths (#812)", () => {
  const old = oldSave();
  const snapshot = deserialize(old.bytes);
  const { state } = snapshot;

  it("migrates it to version 51, with its streets 12 m wide", () => {
    expect(snapshot.header.stateVersion).toBe(50);
    expect(state.version).toBe(51);
    expect(ROAD_TYPES.find((t) => t.id === "street")?.width).toBe(12);
    // The street in runs south along x = 5592. Its cells started 5 m from
    // its centre line and now start 6 m out: 5.5 m off is road now.
    expect(atOldWidths(() => cellAt(deserialize(old.bytes).state, STUB.x + 5.5, 600))).not.toBeNull();
    expect(cellAt(state, STUB.x + 5.5, 600)).toBeNull();
    expect(cellAt(state, STUB.x + 6.5, 600)).not.toBeNull();
  });

  it("leaves every building on ground that stands, and none on another's cells", () => {
    const b = state.buildings;
    const owner = new Map<number, number>();
    for (let id = 0; id < buildingIdLimit(b); id++) {
      if (!isBuilding(b, id)) continue;
      expect(lotStands(state, id), `building ${id}`).toBe(true);
      for (const slot of buildingSlots(state, id) ?? []) {
        expect(owner.get(slot), `cell ${slot} of building ${id}`).toBeUndefined();
        owner.set(slot, id);
      }
    }
  });

  it("removes the buildings with no room left, counted in the note", () => {
    let live = 0;
    for (let id = 0; id < buildingIdLimit(state.buildings); id++) if (isBuilding(state.buildings, id)) live++;
    expect(snapshot.removedForWidths).toBeGreaterThan(0);
    expect(live + snapshot.removedForWidths).toBe(old.buildings);
  });

  it("keeps their people, homeless and waiting for a home, with no grievance against the city", () => {
    const p = state.pops;
    expect(popCount(p)).toBe(old.people);
    expect(p.displaced.length).toBeGreaterThan(0);
    for (const id of p.displaced) {
      expect(p.home[id]).toBe(NO_HOME);
      expect(p.displacedBy[id]).toBe(DISPLACED_BY_NONE);
    }
  });

  it("opens a save made since without removing anything", () => {
    const again = deserialize(serialize(state));
    expect(again.removedForWidths).toBe(0);
  });
});
