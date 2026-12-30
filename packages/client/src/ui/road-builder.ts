// The road builder's draft (M5.6-07): a row of slots the player fills, one
// cell for each 3 m slot of the class, and what the sim makes of it. Every
// check and every figure comes from the sim's own functions,
// `roadRowProblems` and `deriveRoadType` (#813), never worked out here a
// second time. Pure, so the panel's state is tested without a page.

import {
  EDGE_KINDS,
  HALF_KINDS,
  ROAD_WIDTH_CLASSES,
  SIDE_LANE_KINDS,
  deriveRoadType,
  roadRowProblems,
  slotSpelling,
  isLane,
  type EdgeKind,
  type LaneDirection,
  type LaneKind,
  type RoadNumbers,
  type SideLaneKind,
  type Slot,
  type SlotKind,
} from "@city-council/sim";

/** The lane kinds the builder offers. A roundabout's ring is one of the three built-in ring types only (M5.6-11). */
export const BUILDER_LANES = ["lane", "highwayLane", "rampLane"] as const satisfies readonly LaneKind[];
export type BuilderLane = (typeof BUILDER_LANES)[number];
export type BuilderKind = BuilderLane | SideLaneKind | EdgeKind;

/** What the list of slots calls each kind. */
export const KIND_LABELS: Record<BuilderKind, string> = {
  lane: "Lane",
  highwayLane: "Highway lane",
  rampLane: "Highway ramp lane",
  busLane: "Bus lane",
  bikeLane: "Bike lane",
  sidewalk: "Sidewalk",
  shoulder: "Shoulder",
  median: "Median",
  parking: "Parking",
  verge: "Verge",
};

/** Whether `kind` comes as a 1.5 m half, two to a slot, as the sim has it. A lane, a bus lane and a parking lane are always a whole slot. */
export function splits(kind: SlotKind): boolean {
  return HALF_KINDS.has(kind);
}

/**
 * One slot of the draft, left to right looking forward: a whole 3 m slot or
 * a 1.5 m half, filled or empty. The draft is a plain list, as the sim's row
 * is, so a half need not sit beside another one: the 3-lane one-way's row
 * starts and ends with a half sidewalk.
 */
export interface Cell {
  kind: SlotKind | null;
  half: boolean;
  direction: LaneDirection | null;
}

export interface BuilderDraft {
  classId: string;
  cells: Cell[];
}

const EMPTY: Cell = { kind: null, half: false, direction: null };
const EMPTY_HALF: Cell = { kind: null, half: true, direction: null };

/** How many 3 m slots class `classId` holds, 0 for none. */
export function slotsOf(classId: string): number {
  return ROAD_WIDTH_CLASSES.classes.find((c) => c.id === classId)?.slots ?? 0;
}

const span = (cell: Cell) => (cell.half ? 1 : 2);

/** A blank draft of the small class. */
export function emptyDraft(classId = "small"): BuilderDraft {
  return { classId, cells: Array.from({ length: slotsOf(classId) }, () => EMPTY) };
}

/** The draft in class `classId`: the slots already filled keep their places from the left, and the row is cut or padded with empty slots to fit. */
export function pickClass(draft: BuilderDraft, classId: string): BuilderDraft {
  const want = slotsOf(classId) * 2;
  if (want === 0) return draft;
  const cells: Cell[] = [];
  let used = 0;
  for (const cell of draft.cells) {
    if (used + span(cell) > want) break;
    cells.push(cell);
    used += span(cell);
  }
  while (want - used >= 2) {
    cells.push(EMPTY);
    used += 2;
  }
  if (want - used === 1) cells.push(EMPTY_HALF);
  return { classId, cells };
}

function isBuilderLane(kind: BuilderKind | LaneKind): kind is BuilderLane {
  return (BUILDER_LANES as readonly string[]).includes(kind);
}

function isLaneCell(cell: Cell | undefined): boolean {
  return cell?.direction != null;
}

/** The lane kind the draft's lanes are, or null before the first lane. */
export function laneKindOf(draft: BuilderDraft): LaneKind | null {
  for (const cell of draft.cells) {
    const slot = slotOf(cell);
    if (slot !== null && isLane(slot)) return slot.kind;
  }
  return null;
}

/** Half slots from the left edge to the start of slot `at`. */
function startOf(draft: BuilderDraft, at: number): number {
  let n = 0;
  for (let i = 0; i < at; i++) n += span(draft.cells[i] as Cell);
  return n;
}

/** A new lane's direction: backward when its middle is left of the road's, forward otherwise, so a lane in the middle runs forward, as traffic keeps right. */
function laneDirection(draft: BuilderDraft, at: number): LaneDirection {
  return startOf(draft, at) + 1 < slotsOf(draft.classId) ? "backward" : "forward";
}

/** A new bus lane's direction (M6-02): that of the traffic on its side of the lanes, which keeps right, or with no lane yet, as a lane there would run. */
function busDirection(draft: BuilderDraft, at: number): LaneDirection {
  const isCarLane = (cell: Cell) => {
    const slot = slotOf(cell);
    return slot !== null && isLane(slot);
  };
  if (!draft.cells.some((cell, i) => i !== at && isCarLane(cell))) return laneDirection(draft, at);
  return draft.cells.slice(0, at).some(isCarLane) ? "forward" : "backward";
}

function withCells(draft: BuilderDraft, at: number, remove: number, ...cells: Cell[]): BuilderDraft {
  if (at < 0 || at + remove > draft.cells.length) return draft;
  const next = draft.cells.slice();
  next.splice(at, remove, ...cells);
  return { ...draft, cells: next };
}

/**
 * Slot `at` filled with `kind`. A lane runs backward left of the middle and
 * forward right of it until flipped, and a bus lane the way of the lanes it
 * is beside. A half takes only a sidewalk, shoulder, median, verge or bike
 * lane. Kinds `kindProblem` refuses leave the draft as
 * it was.
 */
export function fill(draft: BuilderDraft, at: number, kind: BuilderKind, highways: true | string = true): BuilderDraft {
  const cell = draft.cells[at];
  if (cell === undefined || kindProblem(draft, kind, highways, at) !== null) return draft;
  if (cell.half && !splits(kind)) return draft;
  const direction = isBuilderLane(kind) ? laneDirection(draft, at) : kind === "busLane" ? busDirection(draft, at) : null;
  return withCells(draft, at, 1, { kind, half: cell.half, direction });
}

/** Slot `at` emptied. */
export function clear(draft: BuilderDraft, at: number): BuilderDraft {
  const cell = draft.cells[at];
  return cell === undefined ? draft : withCells(draft, at, 1, cell.half ? EMPTY_HALF : EMPTY);
}

/** The lane or bus lane in slot `at` turned round. Anything else is left as it is. */
export function flip(draft: BuilderDraft, at: number): BuilderDraft {
  const cell = draft.cells[at];
  if (!cell || !isLaneCell(cell)) return draft;
  return withCells(draft, at, 1, { ...cell, direction: cell.direction === "forward" ? "backward" : "forward" });
}

/** Why slot `at` cannot be split, or null: only a whole empty slot, sidewalk, shoulder, median, verge or bike lane splits. */
export function splitProblem(draft: BuilderDraft, at: number): string | null {
  const cell = draft.cells[at];
  if (cell === undefined) return "There is no such slot";
  if (cell.half) return "This slot is already a half";
  if (cell.kind !== null && !splits(cell.kind)) return `A ${(KIND_LABELS[cell.kind as BuilderKind] ?? cell.kind).toLowerCase()} is always a whole slot`;
  return null;
}

/** Slot `at` as two 1.5 m halves, each of what the slot held. */
export function split(draft: BuilderDraft, at: number): BuilderDraft {
  if (splitProblem(draft, at) !== null) return draft;
  const half: Cell = { ...(draft.cells[at] as Cell), half: true };
  return withCells(draft, at, 1, half, half);
}

/**
 * The half beside half `at` it joins with, so the whole slot they make
 * starts on a slot line: the next one when `at` starts on one, else the one
 * before. Null when that one is not a half.
 */
export function joinPartner(draft: BuilderDraft, at: number): number | null {
  if (!draft.cells[at]?.half) return null;
  const other = startOf(draft, at) % 2 === 0 ? at + 1 : at - 1;
  return draft.cells[other]?.half ? other : null;
}

/** Half `at` and the half beside it made one whole slot: of their kind when both are one kind, else empty. */
export function join(draft: BuilderDraft, at: number): BuilderDraft {
  const other = joinPartner(draft, at);
  if (other === null) return draft;
  const first = Math.min(at, other);
  const a = draft.cells[first] as Cell;
  const b = draft.cells[first + 1] as Cell;
  return withCells(draft, first, 2, a.kind !== null && a.kind === b.kind ? { ...a, half: false } : EMPTY);
}

/**
 * Why `kind` cannot go in the draft, or null. The first lane sets the road's
 * kind, so the other lane kinds are then refused; a highway ramp comes in
 * the small class only; highway lanes wait for highways to open: `highways`
 * is true once they are, or the lock note. Slot `at`, when given, is left
 * out of the count, since filling it replaces what it holds. A bus lane or a
 * bike lane is refused in slot `at` for the rules it would break there, in
 * the sim's words (M6-02).
 */
export function kindProblem(draft: BuilderDraft, kind: BuilderKind, highways: true | string = true, at: number | null = null): string | null {
  if (kind === "busLane" || kind === "bikeLane") return at === null ? null : sideLaneProblem(draft, kind, at);
  if (!isBuilderLane(kind)) return null;
  if (kind !== "lane" && highways !== true) return highways;
  if (kind === "rampLane" && draft.classId !== "small") return "A highway ramp comes in the small class only";
  const others = at === null ? draft : withCells(draft, at, 1, EMPTY);
  const set = laneKindOf(others);
  if (set !== null && set !== kind) return `This road's lanes are ${(KIND_LABELS[set as BuilderKind] ?? set).toLowerCase()}s: every lane of a road is of one kind`;
  return null;
}

/**
 * The first rule of the sim's a bus or bike lane in slot `at` would break,
 * or null. Read from the row with no other bus or bike lane in it, so a
 * rule another one breaks is not said of this one, and less what the row
 * breaks without it.
 */
function sideLaneProblem(draft: BuilderDraft, kind: SideLaneKind, at: number): string | null {
  const cell = draft.cells[at];
  if (cell === undefined) return "There is no such slot";
  const problems = (own: Slot | null): string[] => {
    const row = draft.cells.flatMap((c, i): Slot[] => {
      const slot = i === at ? own : slotOf(c);
      return slot === null || (i !== at && (slot.kind === "busLane" || slot.kind === "bikeLane")) ? [] : [slot];
    });
    return roadRowProblems(draft.classId, row).filter((p) => !p.startsWith("the row fills"));
  };
  const already = problems(null);
  const own: Slot = kind === "busLane" ? { kind, half: false, direction: busDirection(draft, at) } : { kind, half: cell.half };
  const broken = problems(own).find((p) => !already.includes(p));
  return broken === undefined ? null : sentence(broken);
}

/** One of the sim's messages, with a capital. */
function sentence(message: string): string {
  return message.charAt(0).toUpperCase() + message.slice(1);
}

function slotOf(cell: Cell): Slot | null {
  if (cell.kind === null) return null;
  if (cell.direction !== null) return { kind: cell.kind as LaneKind | "busLane", half: false, direction: cell.direction };
  return { kind: cell.kind as EdgeKind | "bikeLane", half: cell.half };
}

/** The draft as the sim's row, or null while a slot is empty. */
export function rowOf(draft: BuilderDraft): Slot[] | null {
  const row: Slot[] = [];
  for (const cell of draft.cells) {
    const slot = slotOf(cell);
    if (slot === null) return null;
    row.push(slot);
  }
  return row;
}

function slotsText(halves: number): string {
  const whole = Math.floor(halves / 2);
  if (halves % 2 === 0) return `${whole} ${whole === 1 ? "slot" : "slots"}`;
  return whole === 0 ? "a half slot" : `${whole} and a half slots`;
}

/**
 * Every rule the draft breaks, in the sim's words, or none. A draft with
 * empty slots says how much is left; the sim's row check then reads the
 * slots that are filled, so a lane rule already broken shows before the row
 * is full.
 */
export function problemsOf(draft: BuilderDraft, highways: true | string = true): string[] {
  let empty = 0;
  const filled: Slot[] = [];
  for (const cell of draft.cells) {
    const slot = slotOf(cell);
    if (slot === null) empty += span(cell);
    else filled.push(slot);
  }
  const problems = roadRowProblems(draft.classId, filled).filter((p) => empty === 0 || !p.startsWith("the row fills"));
  if (empty > 0) problems.unshift(`fill the class: ${slotsText(empty)} still empty`);
  // A row copied from a highway type before highways open: the sim would refuse it with the lock note.
  const lanes = laneKindOf(draft);
  if (lanes !== null && lanes !== "lane" && highways !== true) problems.push(highways);
  return problems.map(sentence);
}

/** What a road of the draft carries and costs, from the sim's `deriveRoadType`, or null while it breaks a rule. */
export function figuresOf(draft: BuilderDraft): RoadNumbers | null {
  const row = rowOf(draft);
  if (row === null || roadRowProblems(draft.classId, row).length > 0) return null;
  return deriveRoadType(draft.classId, row);
}

/** The row's spellings, as `CreateRoadType` takes them. */
export function spellingsOf(draft: BuilderDraft): string[] | null {
  return rowOf(draft)?.map(slotSpelling) ?? null;
}

/** A draft holding a type's row, to start a new type from. */
export function draftOf(classId: string, slots: readonly Slot[]): BuilderDraft {
  const cells: Cell[] = slots.map((slot) => ({ kind: slot.kind, half: slot.half, direction: "direction" in slot ? slot.direction : null }));
  return pickClass({ classId, cells }, classId);
}

/** The junction rule a type is under, in words. */
export function junctionRule(n: RoadNumbers): string {
  if (n.roundabout) return "Roundabout: traffic on the ring goes first";
  if (n.merge && n.priority) return "Merges onto highways, and yields where it meets a road";
  if (n.merge) return "Merges and splits with other highways, no crossings";
  if (n.signals) return "Signals where it meets another road";
  if (n.priority) return "Yields at junctions, stop-free where every road yields";
  return "Joins other roads as they do";
}

/** Which sides a road of the draft can be zoned on, in words. */
export function zoningText(n: RoadNumbers): string {
  if (n.kind !== "road") return "Neither: a highway is never zoned";
  if (n.zoneLeft && n.zoneRight) return "Both sides";
  if (n.zoneLeft) return "The left side only";
  if (n.zoneRight) return "The right side only";
  return "Neither side";
}

/** A road kind's name, for the lane kinds the builder offers. */
export function kindName(n: RoadNumbers): string {
  return n.kind === "highwayRamp" ? "Highway ramp" : n.kind === "highway" ? "Highway" : n.kind === "roundabout" ? "Roundabout" : "Road";
}

/** The kinds the list offers, lanes first, then the bus lane and the bike lane. */
export const BUILDER_KINDS: readonly BuilderKind[] = [...BUILDER_LANES, ...SIDE_LANE_KINDS, ...EDGE_KINDS];

/** Whether a lane kind makes a highway or a ramp, which waits for highways to open. */
export function needsHighways(kind: BuilderKind): boolean {
  return isBuilderLane(kind) && kind !== "lane";
}

/** One piece of a cross-section: where it sits across the road, in half slots from the left edge, and what it is. */
export interface SectionPiece {
  /** Half slots from the left edge. */
  at: number;
  /** 1 for a half, 2 for a whole slot. */
  span: 1 | 2;
  /** Null for an empty slot. */
  kind: SlotKind | null;
  direction: LaneDirection | null;
  /** The draft's slot it is, for a click on it. */
  cell: number;
}

/** The draft's cross-section, left to right looking forward, empty slots included. */
export function sectionOf(draft: BuilderDraft): SectionPiece[] {
  let at = 0;
  return draft.cells.map((cell, i) => {
    const piece: SectionPiece = { at, span: cell.half ? 1 : 2, kind: cell.kind, direction: cell.direction, cell: i };
    at += piece.span;
    return piece;
  });
}

/** A type's cross-section from its row, as the picker and a read-only view draw it. */
export function sectionOfRow(classId: string, slots: readonly Slot[]): SectionPiece[] {
  return sectionOf(draftOf(classId, slots));
}
