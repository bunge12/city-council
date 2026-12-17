// #901: an upgrade that keeps a road's width class but drops the sidewalk on
// a side closes that side's cells (CELL_NO_SIDEWALK). The buildings on them
// are taken, so the upgrade counts them and pays for them, as a widening
// does (PRD, "Widening takes the lots beside it").

import { describe, expect, it } from "vitest";
import {
  CONNECTION_BALANCE,
  NONE,
  TIME_BALANCE,
  ZONING_BALANCE,
  connectionEnd,
  createState,
  CELL_NO_SIDEWALK,
  CELL_OPEN,
  cellAt,
  deserialize,
  hashState,
  isBuilding,
  serialize,
  previewUpgradeRoad,
  step,
  type Command,
  type DroppedCommand,
  type SimState,
} from "../src/index";
import { buildingsOnSides } from "../src/buildings/where";
import { isSegment } from "../src/roads/network";
import { cloneState } from "../src/state";
import { credited } from "./credited";
import { funded } from "./funds";
import { holdDemand } from "./demand-helper";
import { submit, withEnds } from "./seen-ends";

const CELL = ZONING_BALANCE.cellSize;
const DAY = TIME_BALANCE.ticksPerDay;

let seq = 0;
const command = (type: string, payload: unknown): Command => ({ seq: ++seq, playerId: "p1", type, payload });

function ok(state: SimState, c: Command): void {
  expect(submit(state, c), c.type).toEqual({ ok: true });
  const dropped: DroppedCommand[] = step(state);
  while (state.pending.length > 0) dropped.push(...step(state));
  expect(dropped).toEqual([]);
  expect(state.log.at(-1)?.seq, `${c.type} should apply`).toBe(c.seq);
}

interface Street { x: number; z: number; dx: number; dz: number; segs: number[] }

/** Houses on both sides of a street 20 cells long from the first outside connection's stub, grown 30 days. */
function grown(): { state: SimState; s: Street } {
  const state = credited(funded(createState(2026)));
  const r = state.roads;
  const edge = state.connections[0] ?? NONE;
  const inner = connectionEnd(r, edge);
  const dx = ((r.nodeX[inner] ?? 0) - (r.nodeX[edge] ?? 0)) / CONNECTION_BALANCE.stubLength;
  const dz = ((r.nodeZ[inner] ?? 0) - (r.nodeZ[edge] ?? 0)) / CONNECTION_BALANCE.stubLength;
  const x = r.nodeX[inner] ?? 0;
  const z = r.nodeZ[inner] ?? 0;
  const before = r.segA.length;
  ok(state, command("BuildRoad", { from: { x, z }, to: { x: x + dx * CELL * 20, z: z + dz * CELL * 20 }, type: "street" }));
  const segs: number[] = [];
  for (let seg = before; seg < r.segA.length; seg++) if (isSegment(r, seg)) segs.push(seg);
  for (const side of [1, -1]) {
    const off = side * (5 + (CELL * 4) / 2);
    const nx = -dz * off;
    const nz = dx * off;
    const a = 2;
    const b = CELL * 20 - 2;
    ok(state, command("ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: x + dx * a + nx, z: z + dz * a + nz }, to: { x: x + dx * b + nx, z: z + dz * b + nz }, width: CELL * 4 - 4 }] }));
  }
  holdDemand({ residential: 80, commercial: 80, office: 80, industrial: 80 }, () => {
    for (let i = 0; i < 30 * DAY; i++) step(state);
  });
  return { state, s: { x, z, dx, dz, segs } };
}

const town = grown();
const fresh = () => ({ state: cloneState(town.state), s: town.s });

function live(state: SimState): number[] {
  const out: number[] = [];
  for (let id = 0; id < state.buildings.flags.length; id++) if (isBuilding(state.buildings, id)) out.push(id);
  return out;
}

/** The status of the cell one deep in the middle of the street, on its left (side bit 0) or right (1). */
function middleCell(state: SimState, s: Street, side: 0 | 1) {
  for (const sign of [1, -1]) {
    const off = sign * (5 + CELL * 1.5);
    const at = CELL * 10.5;
    const cell = cellAt(state, s.x + s.dx * at - s.dz * off, s.z + s.dz * at + s.dx * off);
    if (cell && cell.side === side) return cell.status;
  }
  throw new Error(`no cell on side ${side}`);
}

/** Steps `state` and a copy loaded from its save `days` game days, and expects them to agree all the way. */
function expectSameAsLoaded(state: SimState, days: number): void {
  const loaded = deserialize(serialize(state)).state;
  expect(hashState(loaded)).toBe(hashState(state));
  for (let i = 0; i < days * DAY; i++) {
    step(state);
    step(loaded);
  }
  expect(live(loaded)).toEqual(live(state));
  expect(hashState(loaded)).toBe(hashState(state));
}

const NO_RIGHT = ["sidewalk", "lane-backward", "lane-forward", "parking"];
const NO_LEFT = ["parking", "lane-backward", "lane-forward", "sidewalk"];

describe("an upgrade that keeps the width but drops a sidewalk (#901)", () => {
  for (const [name, slots, lost] of [["right", NO_RIGHT, 1], ["left", NO_LEFT, 0]] as const) {
    it(`takes and pays for the buildings on the ${name} side, and leaves the other side's`, () => {
      const { state, s } = fresh();
      const kept = lost === 0 ? 1 : 0;
      ok(state, command("CreateRoadType", { name: "Kerbless", class: "small", slots }));
      const onLost = new Set(s.segs.flatMap((seg) => buildingsOnSides(state, seg, lost === 0 ? [true, false] : [false, true])));
      const onKept = new Set(s.segs.flatMap((seg) => buildingsOnSides(state, seg, kept === 0 ? [true, false] : [false, true])));
      expect(onLost.size).toBeGreaterThan(0);
      expect(onKept.size).toBeGreaterThan(0);
      const payload = withEnds(state.roads, { segments: s.segs, type: "custom:1" });
      const preview = previewUpgradeRoad(state, payload);
      if (!preview.ok) throw new Error(preview.reason);
      expect(preview.clears.ids).toEqual([...onLost].sort((p, q) => p - q));
      expect(preview.clears.compensation.total).toBeGreaterThan(0);
      ok(state, command("UpgradeRoad", payload));
      expect(state.logSpent.at(-1)).toBe(preview.plan.cost + preview.clears.compensation.total);
      for (const id of onLost) expect(isBuilding(state.buildings, id), `building ${id}`).toBe(false);
      for (let i = 0; i < DAY; i++) step(state);
      expect(middleCell(state, s, lost)).toBe(CELL_NO_SIDEWALK);
      expect(middleCell(state, s, kept)).toBe(CELL_OPEN);
      expectSameAsLoaded(state, 2);
    });
  }

  it("follows the sides round when the upgrade turns the road into a one-way running the other way", () => {
    const { state, s } = fresh();
    // Its sidewalk on its right: run from node B, the street's right becomes the one-way's left, which has none.
    ok(state, command("CreateRoadType", { name: "Right walk", class: "small", slots: ["parking", "lane-forward", "lane-forward", "sidewalk"] }));
    const onRight = new Set(s.segs.flatMap((seg) => buildingsOnSides(state, seg, [false, true])));
    expect(onRight.size).toBeGreaterThan(0);
    const payload = withEnds(state.roads, { segments: s.segs, type: "custom:1", from: s.segs.map((seg) => state.roads.segB[seg]) });
    const preview = previewUpgradeRoad(state, payload);
    if (!preview.ok) throw new Error(preview.reason);
    expect(preview.plan.reverse.every((r) => r)).toBe(true);
    expect(preview.clears.ids).toEqual([...onRight].sort((p, q) => p - q));
    const onLeft = s.segs.flatMap((seg) => buildingsOnSides(state, seg, [true, false]));
    ok(state, command("UpgradeRoad", payload));
    for (const id of onRight) expect(isBuilding(state.buildings, id), `building ${id}`).toBe(false);
    for (const id of onLeft) expect(isBuilding(state.buildings, id), `building ${id}`).toBe(true);
    for (let i = 0; i < DAY; i++) step(state);
    // The street's left is the one-way's right now, with the sidewalk.
    expect(middleCell(state, s, 1)).toBe(CELL_OPEN);
    expect(middleCell(state, s, 0)).toBe(CELL_NO_SIDEWALK);
    expectSameAsLoaded(state, 1);
  });

  it("takes the sidewalk side's buildings when a one-way with one sidewalk is reversed", () => {
    const { state, s } = fresh();
    ok(state, command("CreateRoadType", { name: "Left walk", class: "small", slots: ["sidewalk", "lane-forward", "lane-forward", "parking"] }));
    ok(state, command("UpgradeRoad", withEnds(state.roads, { segments: s.segs, type: "custom:1" })));
    for (let i = 0; i < DAY; i++) step(state);
    const onLeft = new Set(s.segs.flatMap((seg) => buildingsOnSides(state, seg, [true, false])));
    expect(onLeft.size).toBeGreaterThan(0);
    const payload = withEnds(state.roads, { segments: s.segs, type: "custom:1" });
    const preview = previewUpgradeRoad(state, payload);
    if (!preview.ok) throw new Error(preview.reason);
    expect(preview.plan.reverse.every((r) => r)).toBe(true);
    expect(preview.clears.ids).toEqual([...onLeft].sort((p, q) => p - q));
    ok(state, command("UpgradeRoad", payload));
    expect(state.logSpent.at(-1)).toBe(preview.plan.cost + preview.clears.compensation.total);
    for (let i = 0; i < DAY; i++) step(state);
    // Reversed, the segment's left is the ground that was its right, and has the sidewalk.
    expect(middleCell(state, s, 0)).toBe(CELL_OPEN);
    expect(middleCell(state, s, 1)).toBe(CELL_NO_SIDEWALK);
    expectSameAsLoaded(state, 1);
  });

  it("refuses to undo a sidewalk given back once buildings stand beside it", () => {
    const { state, s } = fresh();
    ok(state, command("CreateRoadType", { name: "Kerbless", class: "small", slots: NO_RIGHT }));
    ok(state, command("UpgradeRoad", withEnds(state.roads, { segments: s.segs, type: "custom:1" })));
    ok(state, command("UpgradeRoad", withEnds(state.roads, { segments: s.segs, type: "street" })));
    expect(state.undo.at(-1)?.took).toBe(0);
    holdDemand({ residential: 80, commercial: 80, office: 80, industrial: 80 }, () => {
      for (let i = 0; i < 20 * DAY; i++) step(state);
    });
    expect(s.segs.flatMap((seg) => buildingsOnSides(state, seg, [false, true])).length).toBeGreaterThan(0);
    const result = submit(state, command("Undo", {}));
    const reason = result.ok ? (step(state).at(-1)?.reason ?? "") : result.reason;
    expect(reason).toMatch(/buildings stand beside the sidewalk/);
  });

  it("opens a side's cells again when an upgrade gives it back its sidewalk", () => {
    const { state, s } = fresh();
    ok(state, command("CreateRoadType", { name: "Kerbless", class: "small", slots: NO_RIGHT }));
    ok(state, command("UpgradeRoad", withEnds(state.roads, { segments: s.segs, type: "custom:1" })));
    for (let i = 0; i < DAY; i++) step(state);
    expect(middleCell(state, s, 1)).toBe(CELL_NO_SIDEWALK);
    ok(state, command("UpgradeRoad", withEnds(state.roads, { segments: s.segs, type: "street" })));
    for (let i = 0; i < DAY; i++) step(state);
    expect(middleCell(state, s, 1)).toBe(CELL_OPEN);
    expectSameAsLoaded(state, 1);
  });
});
