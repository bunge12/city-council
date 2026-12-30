// A road's cross-section as a row of slots (M5.6-01).
//
// Every road belongs to one of three width classes, and its width is a row
// of 3 m slots from its left edge to its right, looking along the road from
// its first node to its last. Some kinds of slot also come as a 1.5 m half,
// and two halves fill one slot. A lane carries a direction: forward runs the
// way the road was drawn, backward against it. See "Road widths and the road
// builder" under M5.6 in the PRD.
//
// Widths are counted in halves, which are whole numbers, so every check here
// is integer arithmetic (rule 6).

/**
 * The kinds of lane. A road's lanes are all of one kind, and that kind makes it a road, a highway, a highway ramp
 * or a roundabout's ring (M5.6-11).
 */
export const LANE_KINDS = ["lane", "highwayLane", "rampLane", "ringLane"] as const;
export type LaneKind = (typeof LANE_KINDS)[number];

/** The kinds of slot that are not lanes. Drawn only, except that a sidewalk at the edge lets that side be zoned. */
export const EDGE_KINDS = ["sidewalk", "shoulder", "median", "parking", "verge"] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

/**
 * The lanes no car drives in (M6-01). A bus lane runs one way and sits on the kerb side of its direction's lanes. A
 * bike lane sits between the lanes and the sidewalk and serves the direction of the lane it is beside. Neither counts
 * as a lane: they add nothing to a direction's lanes or capacity, and only a road of kind road may have them.
 */
export const SIDE_LANE_KINDS = ["busLane", "bikeLane"] as const;
export type SideLaneKind = (typeof SIDE_LANE_KINDS)[number];

export type SlotKind = LaneKind | SideLaneKind | EdgeKind;

/** Every kind of slot there is. */
export const SLOT_KINDS: readonly SlotKind[] = [...LANE_KINDS, ...SIDE_LANE_KINDS, ...EDGE_KINDS];

/** The kinds that also come as a 1.5 m half. A lane of any kind, a bus lane and a parking lane are always a whole slot. */
export const HALF_KINDS: ReadonlySet<SlotKind> = new Set<SlotKind>(["sidewalk", "shoulder", "median", "verge", "bikeLane"]);

export type LaneDirection = "forward" | "backward";

/** One slot of a row, as the sim reads it. */
export type Slot =
  | { readonly kind: LaneKind; readonly half: false; readonly direction: LaneDirection }
  | { readonly kind: "busLane"; readonly half: false; readonly direction: LaneDirection }
  | { readonly kind: "bikeLane"; readonly half: boolean }
  | { readonly kind: EdgeKind; readonly half: boolean };

/** A direction's bike lane: none, a painted one (a 1.5 m half) or a protected one (a whole slot, or two halves side by side). */
export type BikeLane = "none" | "painted" | "protected";

/** A width class: how many slots a road of it holds. */
export interface WidthClass {
  id: string;
  /** Whole slots across the road. */
  slots: number;
}

/** The width classes as written in the balance file. */
export interface WidthClassBalance {
  /** Metres across one slot. */
  slotWidth: number;
  classes: WidthClass[];
}

function isLaneKind(kind: string): kind is LaneKind {
  return (LANE_KINDS as readonly string[]).includes(kind);
}

function isEdgeKind(kind: string): kind is EdgeKind {
  return (EDGE_KINDS as readonly string[]).includes(kind);
}

/**
 * A slot from its spelling in the balance file: a kind alone for a whole
 * slot (`"sidewalk"`), `-half` after it for a half (`"shoulder-half"`), and a
 * lane's or bus lane's direction after it (`"lane-forward"`,
 * `"highwayLane-backward"`, `"busLane-forward"`).
 * Undefined when the spelling names no slot.
 */
export function parseSlot(spelling: string): Slot | undefined {
  const dash = spelling.indexOf("-");
  const kind = dash < 0 ? spelling : spelling.slice(0, dash);
  const rest = dash < 0 ? "" : spelling.slice(dash + 1);
  if (isLaneKind(kind) || kind === "busLane") {
    if (rest === "forward" || rest === "backward") return { kind, half: false, direction: rest };
    return undefined;
  }
  if (isEdgeKind(kind) || kind === "bikeLane") {
    if (rest === "") return { kind, half: false };
    if (rest === "half" && HALF_KINDS.has(kind)) return { kind, half: true };
  }
  return undefined;
}

/** A slot's spelling in the balance file. The inverse of `parseSlot`. */
export function slotSpelling(slot: Slot): string {
  if ("direction" in slot) return `${slot.kind}-${slot.direction}`;
  return slot.half ? `${slot.kind}-half` : slot.kind;
}

/** Whether a slot is a lane cars drive in. A bus lane is not, though it has a direction. */
export function isLane(slot: Slot): slot is Extract<Slot, { kind: LaneKind }> {
  return isLaneKind(slot.kind);
}

/**
 * Every problem with a row of slots for a class of `classSlots` whole slots,
 * or none. A row is valid when it has at least one lane, its lanes are all of
 * one lane kind, each direction's lanes sit together with traffic keeping
 * right (backward lanes left of forward ones, looking forward), its bus and
 * bike lanes sit where `sideLaneProblems` says, and its slots fill the class
 * exactly. Run when the balance loads, and by the road
 * builder on a row the player made.
 */
export function checkSlotRow(row: readonly Slot[], classSlots: number): string[] {
  const errors: string[] = [];
  let halves = 0;
  let laneKind: LaneKind | undefined;
  let mixed = false;
  // Where each direction's lanes start and end, and how many there are.
  const first = { forward: -1, backward: -1 };
  const last = { forward: -1, backward: -1 };
  const count = { forward: 0, backward: 0 };
  row.forEach((slot, i) => {
    halves += slot.half ? 1 : 2;
    if (!isLane(slot)) return;
    if (laneKind === undefined) laneKind = slot.kind;
    else if (slot.kind !== laneKind) mixed = true;
    if (first[slot.direction] < 0) first[slot.direction] = i;
    last[slot.direction] = i;
    count[slot.direction]++;
  });
  if (laneKind === undefined) errors.push("a road needs at least one lane");
  if (mixed) errors.push("every lane of a road must be of one kind");
  for (const direction of ["forward", "backward"] as const) {
    if (count[direction] > 0 && last[direction] - first[direction] + 1 !== count[direction]) {
      errors.push(`the ${direction} lanes must sit together`);
    }
  }
  if (count.forward > 0 && count.backward > 0 && first.forward < last.backward) {
    errors.push("traffic keeps right: the backward lanes go left of the forward ones");
  }
  if (laneKind !== undefined) errors.push(...sideLaneProblems(row, laneKind));
  const want = classSlots * 2;
  if (halves !== want) {
    const has = halves % 2 === 0 ? `${halves / 2} slots` : `${(halves - 1) / 2} and a half slots`;
    errors.push(`the row fills ${has}, and its class holds ${classSlots}`);
  }
  return errors;
}

/** Which side of all the row's lanes slot `at` is on: -1 left of them, 1 right, 0 among them. */
function sideOfLanes(row: readonly Slot[], at: number): -1 | 0 | 1 {
  if (at < row.findIndex(isLane)) return -1;
  return at > row.findLastIndex(isLane) ? 1 : 0;
}

/**
 * Every rule the bus and bike lanes of a row with lanes break, or none
 * (M6-01). Both go on a road only. A bus lane needs a lane of its own
 * direction and sits on the kerb side of all of them; a bike lane sits
 * outside all the lanes, on either side of a one-way. No sidewalk comes
 * between either and the lanes.
 */
function sideLaneProblems(row: readonly Slot[], laneKind: LaneKind): string[] {
  // A set, so a rule two slots break is said once.
  const errors = new Set<string>();
  const from = row.findIndex(isLane);
  const to = row.findLastIndex(isLane);
  row.forEach((slot, at) => {
    if (slot.kind !== "busLane" && slot.kind !== "bikeLane") return;
    const name = slot.kind === "busLane" ? "bus lane" : "bike lane";
    if (laneKind !== "lane") {
      errors.add(`a ${name} goes on a road only, not on a highway, a ramp or a roundabout`);
      return;
    }
    const side = sideOfLanes(row, at);
    if (slot.kind === "busLane") {
      if (!row.some((s) => isLane(s) && s.direction === slot.direction)) {
        errors.add(`a ${slot.direction} bus lane needs a ${slot.direction} lane beside it`);
        return;
      }
      if (side !== (slot.direction === "forward" ? 1 : -1)) {
        errors.add(`a ${slot.direction} bus lane goes on the kerb side of the ${slot.direction} lanes`);
        return;
      }
    } else if (side === 0) {
      errors.add("a bike lane goes between the lanes and the sidewalk");
      return;
    }
    const between = side < 0 ? row.slice(at + 1, from) : row.slice(to + 1, at);
    if (between.some((s) => s.kind === "sidewalk")) errors.add(`a ${name} goes between the lanes and the sidewalk`);
  });
  return [...errors];
}

/** The bus lane and bike lane of each direction of a row. */
export interface RowSideLanes {
  busLaneForward: boolean;
  busLaneBackward: boolean;
  bikeLaneForward: BikeLane;
  bikeLaneBackward: BikeLane;
}

/**
 * The bus and bike lanes of a valid row, by direction. A bike lane serves
 * the direction of the lane nearest it, so a one-way's serves forward on
 * either side. A direction with both kinds of bike lane has a protected one.
 */
export function rowSideLanes(row: readonly Slot[]): RowSideLanes {
  const bus = { forward: false, backward: false };
  const bike: Record<LaneDirection, BikeLane> = { forward: "none", backward: "none" };
  const lanes = row.filter(isLane);
  row.forEach((slot, at) => {
    if (slot.kind === "busLane") bus[slot.direction] = true;
    if (slot.kind !== "bikeLane") return;
    const lane = sideOfLanes(row, at) < 0 ? lanes[0] : lanes[lanes.length - 1];
    if (lane === undefined) return;
    // Two halves side by side fill one slot, so they are a whole one.
    const whole = !slot.half || row[at - 1]?.kind === "bikeLane" || row[at + 1]?.kind === "bikeLane";
    if (whole) bike[lane.direction] = "protected";
    else if (bike[lane.direction] === "none") bike[lane.direction] = "painted";
  });
  return { busLaneForward: bus.forward, busLaneBackward: bus.backward, bikeLaneForward: bike.forward, bikeLaneBackward: bike.backward };
}

/** What a valid row works out to: lanes and whether it runs one way. */
export interface SlotRowLanes {
  /** Lanes across the road, both directions. */
  lanes: number;
  /** True when every lane runs forward. */
  oneWay: boolean;
  /** The one kind of lane on the road. */
  laneKind: LaneKind;
}

/** A valid row's lanes. Undefined for a row with no lane. */
export function slotRowLanes(row: readonly Slot[]): SlotRowLanes | undefined {
  let lanes = 0;
  let backward = 0;
  let laneKind: LaneKind | undefined;
  for (const slot of row) {
    if (!isLane(slot)) continue;
    lanes++;
    if (slot.direction === "backward") backward++;
    laneKind ??= slot.kind;
  }
  return laneKind === undefined ? undefined : { lanes, oneWay: backward === 0, laneKind };
}
