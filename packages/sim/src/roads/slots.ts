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

export type SlotKind = LaneKind | EdgeKind;

/** The kinds that also come as a 1.5 m half. A lane of any kind and a parking lane are always a whole slot. */
export const HALF_KINDS: ReadonlySet<SlotKind> = new Set<SlotKind>(["sidewalk", "shoulder", "median", "verge"]);

export type LaneDirection = "forward" | "backward";

/** One slot of a row, as the sim reads it. */
export type Slot =
  | { readonly kind: LaneKind; readonly half: false; readonly direction: LaneDirection }
  | { readonly kind: EdgeKind; readonly half: boolean };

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
 * lane's direction after the lane (`"lane-forward"`, `"highwayLane-backward"`).
 * Undefined when the spelling names no slot.
 */
export function parseSlot(spelling: string): Slot | undefined {
  const dash = spelling.indexOf("-");
  const kind = dash < 0 ? spelling : spelling.slice(0, dash);
  const rest = dash < 0 ? "" : spelling.slice(dash + 1);
  if (isLaneKind(kind)) {
    if (rest === "forward" || rest === "backward") return { kind, half: false, direction: rest };
    return undefined;
  }
  if (isEdgeKind(kind)) {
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

/** Whether a slot is a lane. */
export function isLane(slot: Slot): slot is Extract<Slot, { direction: LaneDirection }> {
  return isLaneKind(slot.kind);
}

/**
 * Every problem with a row of slots for a class of `classSlots` whole slots,
 * or none. A row is valid when it has at least one lane, its lanes are all of
 * one lane kind, each direction's lanes sit together with traffic keeping
 * right (backward lanes left of forward ones, looking forward), and its
 * slots fill the class exactly. Run when the balance loads, and by the road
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
  const want = classSlots * 2;
  if (halves !== want) {
    const has = halves % 2 === 0 ? `${halves / 2} slots` : `${(halves - 1) / 2} and a half slots`;
    errors.push(`the row fills ${has}, and its class holds ${classSlots}`);
  }
  return errors;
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
