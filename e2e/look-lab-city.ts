// The look lab's city (M5.5-01, #654), built and grown in Node with the sim
// from commands alone on seed 2026, as the walkthrough cities are, so it
// stays valid whatever later changes the sim makes, and the M5.5
// walkthrough can open it too. It holds what the look issues change, each
// where a fixed camera finds it (look-lab-scenes.ts):
//
// - A highway on from the north outside connection's stub, then an avenue
//   south into `DOWNTOWN`, a grid of blocks at density 3: offices and
//   towers inside, shops along the avenue, City Hall at its south edge.
// - West of it, `MIXED_STREET`, mixed at density 2, and beyond that
//   `HOUSE_STREET`, houses at density 1 on both sides with yards.
// - East of it, `FACTORY_STREET`, industry at densities 2 and 3: sheds,
//   factories and a tank farm.
// - North-east, `FLYOVER`: a highway off a short ramp from the first one that climbs onto an
//   elevated stretch over `FLYOVER_STREET`, comes down, and dives into a
//   tunnel, with highway ramps from its elevated stretch down to the street.
// - Far south, `BRIDGE`: a street across seed 2026's inlet, on low banks
//   that slope down to the water.
// - South-west, `ROUNDABOUT`: four streets into a ring from the
//   roundabout generator, wide enough for trees on its island (M5.6-17).
// - South-east, `INTERCHANGE`: a highway on its own, west to east, and a
//   trumpet from the interchange generator where another ends on it from
//   the south (M5.6-17).
// - West of that, `SIDE_LANES`: a street with bike lanes, an avenue with
//   bus lanes and one with bike lanes, side by side, with a street across
//   all three (M6-02).
// - South of those, `STATIONS`: a street with a bus station of each size on
//   it, and bus lines that start at them (M6-24).
//
// The bars are held full while the city grows, with the daily assignment
// on, so every period has traffic. The last few days run on held bars too,
// so buildings are still going up when the city is saved, paused.

import {
  TIME_BALANCE,
  createState,
  deserialize,
  creditMilestones,
  draftInterchange,
  draftRoundabout,
  fundCity,
  linePathOf,
  placeCityHallNear,
  planItems,
  serialize,
  step,
  submit,
  type SimState,
} from "../packages/sim/src/index";
import { placeStation } from "../packages/client/test/bus-town";
import { FULL_DEMAND, holdDemand } from "../packages/sim/test/demand-helper";

export const SEED = 2026;
const DAY = TIME_BALANCE.ticksPerDay;
/** Game days the city grows with every bar held full. Long enough for towers on the downtown blocks and traffic on every period. */
export const GROWN_DAYS = 150;
/** A fixture's funds: two districts of towers are dear, and the look is what the city is for. */
const FUNDS = 1_000_000_000_000;

export const STUB = { x: 5592, z: 200 };
/** Where the north highway ends and the avenue into downtown begins. */
export const HIGHWAY_END = { x: STUB.x, z: STUB.z + 200 };
/** The avenue's end, the north-west corner of downtown's middle column. */
export const GATE = { x: 5592, z: 960 };
export const SPACING = 96;
/** Downtown's blocks: `COLS` by `ROWS`, west to east from `X0`, north to south from `GATE.z`. */
const COLS = 6;
const ROWS = 3;
export const X0 = GATE.x - (COLS / 2) * SPACING;
export const X1 = X0 + COLS * SPACING;
export const DOWNTOWN = { x0: X0, x1: X1, z0: GATE.z, z1: GATE.z + ROWS * SPACING };
/** The mixed street, north to south a block west of downtown. */
export const MIXED_STREET = { x: X0 - 70, z0: DOWNTOWN.z0, z1: DOWNTOWN.z1 };
/** The houses' street, west from the mixed street's middle. */
export const HOUSE_STREET = { z: (DOWNTOWN.z0 + DOWNTOWN.z1) / 2, x0: MIXED_STREET.x - 300, x1: MIXED_STREET.x };
/** The factories' street, east from downtown's middle row. */
export const FACTORY_STREET = { z: DOWNTOWN.z0 + SPACING + SPACING / 2, x0: X1, x1: X1 + 320 };
/** The flyover highway, east from half way along the north highway, and the street under its elevated stretch. */
export const FLYOVER = { z: (STUB.z + HIGHWAY_END.z) / 2, x0: STUB.x, up: STUB.x + 200, down: STUB.x + 500, tunnelFrom: STUB.x + 700, tunnelTo: STUB.x + 950, x1: STUB.x + 1100 };
export const FLYOVER_STREET = { x: STUB.x + 350, z0: FLYOVER.z - 220, z1: FLYOVER.z + 260 };
/** The building site's street, south from downtown's south-west corner, zoned last. */
export const SITE_STREET = { x: X0, z0: DOWNTOWN.z1, z1: DOWNTOWN.z1 + 140 };
/** Ticks into its construction the site's first building is when the city is saved: a third of `CONSTRUCTION.ticks`. */
const SITE_TICKS = 40;
/** Seed 2026's inlet: water from x = 3488 to 3600 along z = 6600, low banks either side (bridges.spec.ts). */
export const BRIDGE = { x0: 3400, x1: 3700, z: 6600 };
/** Seed 2026's dry, nearly flat square from (4100, 4400) to (4700, 5000), as the sim's roundabout tests have it: a roundabout of radius `radius` where four streets met at its middle. */
export const ROUNDABOUT = { x: 4400, z: 4700, arm: 200, radius: 24 };
/** Dry ground south of downtown: a highway `reach` metres each way from (x, z), west to east, and a trumpet where another, from `ending` metres south, ends on it. */
export const INTERCHANGE = { x: 6000, z: 2400, reach: 1500, ending: 1200 };

/** Seed 2026's gentle ground west of the interchange: the three road types with bus and bike lanes from `x0` to `x1`, each at its own z, and a street across them at `cross`. */
export const SIDE_LANES = {
  x0: 4040,
  x1: 4360,
  cross: 4260,
  roads: [
    { type: "streetBike", z: 2620 },
    { type: "avenueBus", z: 2660 },
    { type: "avenueBike", z: 2700 },
  ],
} as const;

/** The same ground a block south: a street from `x0` to `x1` with the small bus station north of it and the large one south, the middle of each lot at its `x`, and kerb stops at `stops`. */
export const STATIONS = { x0: 3960, x1: 4400, z: 2860, small: 4120, large: 4240, stops: [3990, 4370] } as const;

let seq = 0;
function send(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type, payload });
  if (!result.ok) throw new Error(`${type} ${JSON.stringify(payload)} refused: ${result.reason}`);
  step(state);
  while (state.pending.length > 0) step(state);
}

const road = (state: SimState, from: { x: number; z: number }, to: { x: number; z: number }, type: string, level?: string, toLevel?: string) =>
  send(state, "BuildRoad", { from, to, type, ...(level ? { level } : {}), ...(toLevel ? { toLevel } : {}) });

/** Zones a strip `width` metres wide along the line from `from` to `to`. */
const zone = (state: SimState, kind: string, density: number, from: { x: number; z: number }, to: { x: number; z: number }, width: number) =>
  send(state, "ZoneCells", { zone: kind, density, rects: [{ from, to, width }] });

/** What each downtown block is zoned, by row and then column: offices in the middle, towers either side, shops along the avenue's column. */
const BLOCKS: readonly (readonly string[])[] = [
  ["residential", "office", "commercial", "commercial", "office", "mixed"],
  ["mixed", "office", "commercial", "commercial", "office", "residential"],
  ["residential", "mixed", "commercial", "commercial", "mixed", "residential"],
];

function downtown(state: SimState): void {
  send(state, "BuildRoadGrid", {
    origin: { x: X0, z: DOWNTOWN.z0 },
    along: { x: X1, z: DOWNTOWN.z0 },
    across: { x: X0, z: DOWNTOWN.z1 },
    depth: SPACING - 12,
    width: SPACING - 12,
    type: "street",
  });
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const kind = BLOCKS[row]?.[col] ?? "office";
      const bx = X0 + col * SPACING;
      const mid = DOWNTOWN.z0 + row * SPACING + SPACING / 2;
      zone(state, kind, 3, { x: bx + 3, z: mid }, { x: bx + SPACING - 3, z: mid }, SPACING - 6);
    }
  }
}

/** Both sides of a straight street, `depth` metres deep, at `density`. */
function zoneSides(state: SimState, kind: string, density: number, from: { x: number; z: number }, to: { x: number; z: number }, depth: number): void {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const length = Math.hypot(dx, dz);
  // Across the street, and a little in from each end, clear of the junctions.
  const ax = -dz / length;
  const az = dx / length;
  const ux = dx / length;
  const uz = dz / length;
  const off = 5 + depth / 2;
  // A zone stroke is at most 256 m a side, so a long street is zoned in pieces.
  const run = length - 16;
  const pieces = Math.ceil(run / 240);
  for (const side of [-1, 1]) {
    for (let k = 0; k < pieces; k++) {
      const a = 8 + (run * k) / pieces;
      const b = 8 + (run * (k + 1)) / pieces;
      zone(state, kind, density, { x: from.x + ux * a + ax * off * side, z: from.z + uz * a + az * off * side }, { x: from.x + ux * b + ax * off * side, z: from.z + uz * b + az * off * side }, depth - 2);
    }
  }
}

/** Four streets meeting at `ROUNDABOUT`, then the roundabout the generator drafts there, built as a plan. */
function roundabout(state: SimState): void {
  const r = ROUNDABOUT;
  for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]] as const) road(state, { x: r.x, z: r.z }, { x: r.x + dx * r.arm, z: r.z + dz * r.arm }, "street");
  const draft = draftRoundabout(state, r.x, r.z, { radius: r.radius });
  if (!draft.ok) throw new Error(`no roundabout at the lab city's: ${draft.reason}`);
  send(state, "CreatePlan", { name: "Roundabout" });
  const plan = state.plans.planFlags.length - 1;
  send(state, "AddPlanItems", { plan, items: draft.items });
  send(state, "BuildPlan", { plan, items: planItems(state.plans, plan) });
}

/** The highway through `INTERCHANGE`, then the trumpet the interchange generator drafts for a highway ending on it from the south, built as a plan. */
function interchange(state: SimState): void {
  const i = INTERCHANGE;
  road(state, { x: i.x - i.reach, z: i.z }, { x: i.x + i.reach, z: i.z }, "highway");
  const ending = { from: { x: i.x, z: i.z + i.ending }, to: { x: i.x, z: i.z }, type: "highway" };
  const draft = draftInterchange(state, i.x, i.z, { road: ending, template: "trumpet" });
  if (!draft.ok) throw new Error(`no trumpet at the lab city's interchange: ${draft.reason}`);
  send(state, "CreatePlan", { name: "Interchange" });
  const plan = state.plans.planFlags.length - 1;
  send(state, "AddPlanItems", { plan, items: draft.items });
  send(state, "BuildPlan", { plan, items: planItems(state.plans, plan) });
}

/** The roads of `SIDE_LANES`, and the street across them. */
function sideLanes(state: SimState): void {
  const s = SIDE_LANES;
  for (const { type, z } of s.roads) road(state, { x: s.x0, z }, { x: s.x1, z }, type);
  road(state, { x: s.cross, z: s.roads[0].z - 40 }, { x: s.cross, z: s.roads[2].z + 40 }, "street");
}

/** The street of `STATIONS` with a station of each size, three lines from the small one and six from the large one, routed: a line's first bus stands in its bay at its round's start. */
function busStations(state: SimState): void {
  const s = STATIONS;
  road(state, { x: s.x0, z: s.z }, { x: s.x1, z: s.z }, "street");
  const station = (id: string, x: number, z: number): number => placeStation(state, (type, payload) => send(state, type, payload), id, x, z);
  const small = station("busStation6", s.small, s.z - 20);
  const large = station("busStation12", s.large, s.z + 20);
  const kerb = s.stops.map((x) => {
    send(state, "PlaceStop", { x, z: s.z });
    return state.stops.flags.length - 1;
  });
  for (const to of [...kerb, large]) send(state, "CreateLine", { stops: [small, to] });
  for (const to of [...kerb, ...kerb, ...kerb.slice(0, 1), small]) send(state, "CreateLine", { stops: [large, to] });
  const last = state.lines.flags.length - 1;
  for (let t = 0; linePathOf(state, last) === null; t++) {
    if (t > 10 * DAY) throw new Error("no assignment routed the stations' bus lines in 10 days");
    step(state);
  }
}

/**
 * The state the lab city's commands start from: seed 2026, its milestones credited and its funds put in, which are
 * not commands. The M5.5 walkthrough replays the city's whole log from it (step 14).
 */
export function labCityBase(): SimState {
  const state = createState(SEED);
  creditMilestones(state);
  fundCity(state, FUNDS);
  return state;
}

/** The city, grown and paused. */
export function labCity(): SimState {
  const state = labCityBase();
  holdDemand(FULL_DEMAND, () => {
    road(state, STUB, HIGHWAY_END, "highway");
    road(state, HIGHWAY_END, GATE, "avenue");
    downtown(state);
    // The mixed street and the houses' street off it, and the factories' street off downtown's east edge.
    road(state, { x: MIXED_STREET.x, z: MIXED_STREET.z0 }, { x: MIXED_STREET.x, z: MIXED_STREET.z1 }, "street");
    road(state, { x: MIXED_STREET.x, z: MIXED_STREET.z0 }, { x: X0, z: MIXED_STREET.z0 }, "street");
    road(state, { x: MIXED_STREET.x, z: MIXED_STREET.z1 }, { x: X0, z: MIXED_STREET.z1 }, "street");
    road(state, { x: HOUSE_STREET.x0, z: HOUSE_STREET.z }, { x: HOUSE_STREET.x1, z: HOUSE_STREET.z }, "street");
    road(state, { x: FACTORY_STREET.x0, z: FACTORY_STREET.z }, { x: FACTORY_STREET.x1, z: FACTORY_STREET.z }, "street");
    zoneSides(state, "mixed", 2, { x: MIXED_STREET.x, z: MIXED_STREET.z0 }, { x: MIXED_STREET.x, z: MIXED_STREET.z1 }, 40);
    zoneSides(state, "residential", 1, { x: HOUSE_STREET.x0, z: HOUSE_STREET.z }, { x: HOUSE_STREET.x1 - 40, z: HOUSE_STREET.z }, 32);
    zoneSides(state, "industrial", 3, { x: FACTORY_STREET.x0, z: FACTORY_STREET.z }, { x: (FACTORY_STREET.x0 + FACTORY_STREET.x1) / 2, z: FACTORY_STREET.z }, 48);
    zoneSides(state, "industrial", 2, { x: (FACTORY_STREET.x0 + FACTORY_STREET.x1) / 2, z: FACTORY_STREET.z }, { x: FACTORY_STREET.x1, z: FACTORY_STREET.z }, 40);
    // The flyover: up onto an elevated stretch over its street, down again, and into a tunnel.
    const f = FLYOVER;
    road(state, { x: FLYOVER_STREET.x, z: FLYOVER_STREET.z0 }, { x: FLYOVER_STREET.x, z: FLYOVER_STREET.z1 }, "avenue");
    // A short ramp off the north highway's side starts it: since M5.6-14 a highway may not end on another at one level.
    road(state, { x: f.x0, z: f.z }, { x: f.x0 + 30, z: f.z }, "highwayRamp");
    road(state, { x: f.x0 + 30, z: f.z }, { x: f.up, z: f.z }, "highway", "ground", "elevated1");
    road(state, { x: f.up, z: f.z }, { x: f.down, z: f.z }, "highway", "elevated1");
    road(state, { x: f.down, z: f.z }, { x: f.tunnelFrom, z: f.z }, "highway", "elevated1", "ground");
    road(state, { x: f.tunnelFrom, z: f.z }, { x: f.tunnelTo, z: f.z }, "highway", "ground", "tunnel");
    road(state, { x: f.tunnelTo, z: f.z }, { x: f.x1, z: f.z }, "highway", "tunnel", "ground");
    // Ramps from the elevated stretch down to its street, one each way.
    road(state, { x: FLYOVER_STREET.x - 190, z: f.z }, { x: FLYOVER_STREET.x, z: f.z + 140 }, "highwayRamp", "elevated1", "ground");
    road(state, { x: FLYOVER_STREET.x, z: f.z - 140 }, { x: FLYOVER_STREET.x + 120, z: f.z }, "highwayRamp", "ground", "elevated1");
    // The bridge over the inlet.
    road(state, { x: BRIDGE.x0, z: BRIDGE.z }, { x: BRIDGE.x1, z: BRIDGE.z }, "street");
    placeCityHallNear(state, GATE.x, DOWNTOWN.z1 + 40);
    while (state.tick < GROWN_DAYS * DAY) step(state);
    // Built once the city has grown (M5.6-17), so the rest of it grows as it did before then (the kind drawn for industry since M5.7-05 moves every draw after it).
    roundabout(state);
    interchange(state);
    sideLanes(state);
    busStations(state);
    // The building site: a street zoned last, stepped until its first building is a third of the way up.
    road(state, { x: SITE_STREET.x, z: SITE_STREET.z0 }, { x: SITE_STREET.x, z: SITE_STREET.z1 }, "street");
    const zonedAt = state.tick;
    zoneSides(state, "residential", 2, { x: SITE_STREET.x, z: SITE_STREET.z0 }, { x: SITE_STREET.x, z: SITE_STREET.z1 }, 40);
    let first = -1;
    for (let day = 0; first < 0; day++) {
      if (day > 30 * DAY) throw new Error("nothing was built on the site street in 30 days");
      step(state);
      first = state.buildings.builtAt.findIndex((at, id) => state.buildings.flags[id] !== 0 && at > zonedAt);
    }
    while (state.tick - (state.buildings.builtAt[first] ?? 0) < SITE_TICKS) step(state);
  });
  send(state, "SetSpeed", { speed: 0 });
  return state;
}

/** The city as a city file, with the state it was made from. */
let built: { bytes: Uint8Array; state: SimState } | null = null;

/** The lab city's file, built once per worker: both backends' tests open the same bytes. */
export function labCityFile(): { bytes: Uint8Array; state: SimState } {
  if (!built) {
    const state = labCity();
    built = { bytes: serialize(state), state };
  }
  return built;
}

/** A city file saved running, saved again paused: it then opens with nothing growing, however long the page takes. */
export function pausedFile(bytes: Uint8Array): { bytes: Uint8Array; state: SimState } {
  const { state } = deserialize(bytes);
  send(state, "SetSpeed", { speed: 0 });
  return { bytes: serialize(state), state };
}
