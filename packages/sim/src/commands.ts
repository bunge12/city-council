import {
  buildGridOnOpenGround,
  bulldozeBuildings,
  chargeClears,
  planBulldozeBuildings,
  buildRoadPair,
  previewBuildRoad,
  previewBuildRoadPair,
  previewBulldozeRoad,
  previewUpgradeRoad,
  type RoadPreview,
} from "./buildings/bulldoze";
import { previewBuildRoadGrid } from "./plans/preview";
import { moveMoney } from "./economy/budget";
import { JOBS_BALANCE } from "./jobs/balance";
import { chargePayload, setDevelopmentCharge } from "./economy/charges";
import { setTaxRate, taxRatePayload } from "./economy/tax-rates";
import { farePayload, setFare } from "./economy/fares";
import { checkRepayLoan, checkTakeLoan, repayLoan, takeLoan, takeLoanPayload } from "./economy/loans";
import { keepBuildings } from "./buildings/upkeep";
import { placeLandmark, planPlaceLandmark } from "./buildings/landmarks";
import { LOG_PAGE_SIZE, logLength, recordEntry } from "./log";
import { AddPlanItems, CreatePlan, DeletePlan, RemovePlanItems, RenamePlan, SetPlanReserved } from "./plans/commands";
import { BuildPlan } from "./plans/build";
import { buildRoad } from "./roads/build";
import { gridProblemReason, planRoadGrid } from "./roads/grid";
import { spendingRefusal } from "./economy/spend";
import { grantFor, payloadTypeLock } from "./progression/milestones";
import { bulldozeRoad, upgradeRoad } from "./roads/edit";
import { CreateRoadType, DeleteRoadType } from "./roads/type-commands";
import { endJournal, startJournal, type NetworkOp } from "./roads/network";
import { planSetJunction, setJunction } from "./roads/junctions";
import { refactorJunctions } from "./traffic/junction-load";
import { endTrafficWatch, startTrafficWatch } from "./traffic/traffic";
import { SPEEDS, type SimState, type Speed } from "./state";
import { terrainOf } from "./terrain/cache";
import { applyUndo, hasUndo, planUndo, recordUndo, undoLine, undoReadsCells } from "./undo";
import { ZONING_BALANCE } from "./zoning/balance";
import { endTravelWatch, startTravelWatch } from "./travel-times";
import { placeBusStation, planBulldozeBusStation, planPlaceBusStation, removeStrandedStations } from "./transit/stations";
import { followStops, placeStop, planPlaceStop, planRemoveStop, removeStop, startStopWatch, type StopRow } from "./transit/stops";
import { createLine, deleteLine, dropStopsFromLines, editLine, planCreateLine, planDeleteLine, planLineEdit } from "./transit/lines";
import { cellsSettled, stepCells } from "./zoning/cell-index";
import { checkZoneCells, checkZoneCellsPayload, strokeOf, zoneCellsIfValid } from "./zoning/zone";
import { NO_JOURNALS, journalLostZones, journalPaint } from "./zoning/zone-undo";

/**
 * A request to change the city. `payload` is plain JSON data, so a command
 * can cross a worker or socket boundary and be recorded as is.
 */
export interface Command {
  /** Sequence number assigned by the sender. */
  seq: number;
  /** Who sent it. Every command carries one (CLAUDE.md rule 2). */
  playerId: string;
  type: string;
  payload: unknown;
}

/** Outcome of validating or submitting a command. */
export type CommandResult = { ok: true } | { ok: false; reason: string };

/**
 * A command `submit` accepted that the step then refused, because an
 * earlier command in the same tick made it invalid. Not recorded in the
 * log, so this is the only word the sender gets (issue 94).
 */
export interface DroppedCommand {
  seq: number;
  playerId: string;
  type: string;
  reason: string;
}

export interface CommandDef {
  /** Returns null when the command is valid, or the reason it is not. */
  validate(state: SimState, command: Command): string | null;
  /** Changes state. Only called after `validate` returned null. */
  apply(state: SimState, command: Command): void;
  /**
   * Optional. Checks and applies in one pass, for a command whose check
   * costs as much as applying it: returns null once applied, or the reason
   * and leaves state exactly as it was. When present, the step calls this
   * instead of `validate` and then `apply`. It must refuse exactly what
   * `validate` refuses.
   */
  applyIfValid?(state: SimState, command: Command): string | null;
}

const NoOp: CommandDef = {
  validate: () => null,
  apply: () => undefined,
};

function speedOf(payload: unknown): Speed | null {
  if (typeof payload !== "object" || payload === null) return null;
  const speed = (payload as { speed?: unknown }).speed;
  return (SPEEDS as readonly unknown[]).includes(speed) ? (speed as Speed) : null;
}

const SetSpeed: CommandDef = {
  validate: (_state, command) =>
    speedOf(command.payload) === null
      ? `SetSpeed payload.speed must be one of ${SPEEDS.join(", ")}`
      : null,
  apply: (state, command) => {
    const speed = speedOf(command.payload);
    if (speed !== null) state.speed = speed;
  },
};

/**
 * Asks the test background job (jobs/sum.ts, M5-11) to sum
 * `payload.elements` elements, a whole number from 1 to `maxElements` in
 * jobs.json. The next tick that advances starts it, and it lands
 * `landAfterTicks` later. One at a time: refused while one is asked for or
 * in flight. For the debug panel and the tests of the job plumbing.
 */
const RunTestJob: CommandDef = {
  validate: (state, command) => {
    const elements = (command.payload as { elements?: unknown } | null)?.elements;
    const max = JOBS_BALANCE.sum.maxElements;
    if (!Number.isSafeInteger(elements) || (elements as number) < 1 || (elements as number) > max) return `RunTestJob payload.elements must be a whole number from 1 to ${max}`;
    if (state.jobs.sumAsked > 0 || state.jobs.flight.some((job) => job.kind === "sum")) return "A test job is already running";
    return null;
  },
  apply: (state, command) => {
    state.jobs = { ...state.jobs, sumAsked: (command.payload as { elements: number }).elements };
  },
};

/**
 * Keeps a road command's journal as the sender's newest undo record, tied
 * to the log entry the command is about to get, with the zoning of any
 * road it took away for good and the money it moved. The cells are still
 * laid out for the roads before the command: the step lays them out again
 * after it.
 */
function recordRoadUndo(state: SimState, command: Command, ops: NetworkOp[], spent: number, took: number): void {
  const zones = journalLostZones(state.roads, state.cells, ops);
  recordUndo(state, { playerId: command.playerId, entry: logLength(state), type: command.type, ops, zones, spent, took });
}

/**
 * Applies a road command with the network's journal open, charges its
 * price on its ledger line (`undoLine`), and keeps what it wrote and what
 * it charged (`recordRoadUndo`). The price is the one its plan worked out,
 * the number the tools show, so the readout and the charge cannot
 * disagree (M4-03).
 *
 * A road command that clears buildings charges their compensation too,
 * from the same preview (M4-09), on the tick it applies and before the
 * road changes, while the buildings and their pops are as the preview saw
 * them, and removes them before the road changes (`roadCommand`). The
 * record keeps how many buildings it took
 * (`took`), and undo refuses a command that took any: buildings never come
 * back, so neither does the road that took them.
 */
function undoable(state: SimState, command: Command, price: number, took: number, run: () => void): void {
  startJournal(state.roads);
  let built = false;
  try {
    run();
    built = true;
  } finally {
    recordRoadUndo(state, command, endJournal(state.roads), built ? price : 0, built ? took : 0);
  }
  // Only reached once the roads are built and their record kept.
  if (price !== 0) moveMoney(state, undoLine(command.type), price);
}

/** A road command's preview: its plan, what it clears and why the treasury cannot pay, or why it cannot apply at all. */
type PreviewOf<P> = (state: SimState, payload: unknown, people?: undefined, filled?: undefined, countStops?: boolean) => RoadPreview<P> | { ok: false; reason: string };

/**
 * A road command checked and applied from one preview, `preview`, whose
 * plan `build` carries out: the clears charged, then the road built with
 * the journal open (`undoable`). A new road's or a wider one's preview
 * rehearses the build to find the buildings on its ground, which on the
 * scale cities is 2.5 to 5 ms, so the step previews once, through
 * `applyIfValid`, rather than once in `validate` and again in `apply`
 * (#453). Nothing changes between the two, so both give the same preview.
 */
function roadCommand<P extends { cost: number }>(preview: PreviewOf<P>, build: (state: SimState, plan: P) => void): CommandDef {
  const applyIfValid = (state: SimState, command: Command): string | null => {
    const p = preview(state, command.payload, undefined, undefined, false);
    if (!p.ok) return p.reason;
    if (p.refusal !== null) return p.refusal;
    chargeClears(state, command.playerId, p.clears);
    // The buildings it paid for go on the same tick, as a bulldoze's do. Left for the cells to settle,
    // which a paused game never does, a road removed or changed meanwhile gave their ground back:
    // they stood, paid for and with their expropriations recorded, and newcomers could move in
    // (M4 review, #456). Before the road changes, while the cells are laid out for the roads as they
    // are: removed after, the building index would lay out the new road's cells itself, and the step
    // would never give the change its ticks to settle. Any the rehearsal did not find still go once
    // the cells settle (buildings/upkeep.ts).
    bulldozeBuildings(state, p.clears.ids);
    // An open cost-sharing program's share never reaches the treasury: the construction line carries the city's part (M5-06).
    undoable(state, command, p.plan.cost - p.grant, p.clears.ids.length, () => build(state, p.plan));
    return null;
  };
  return {
    validate: (state, command) => {
      const p = preview(state, command.payload, undefined, undefined, false);
      return p.ok ? p.refusal : p.reason;
    },
    apply: (state, command) => void applyIfValid(state, command),
    applyIfValid,
  };
}

/**
 * A road from `payload.from` to `payload.to` of road type `payload.type`,
 * straight or, with `payload.control`, one quadratic curve through it. See
 * roads/build.ts for the checks. The terrain comes from the seed, so a
 * worker, a server and a replay check against the same ground. Its plan's
 * cost goes on the construction line and the compensation for the
 * buildings it clears on the compensation line, and it is refused when the
 * treasury cannot pay both (`previewBuildRoad`, economy/spend.ts).
 */
const BuildRoad = roadCommand(previewBuildRoad, (state, plan) => buildRoad(state.roads, terrainOf(state.seed), plan));

/**
 * Two parallel roads from one centre line, `payload.gap` metres apart
 * between their edges, of road type `payload.type` (M5.6-09, roads/pair.ts).
 * On a one-way type they run opposite ways, the right-hand one forward
 * unless `payload.swap`. Each is built as a `BuildRoad`, the second after
 * the first, so splits, joins, bridges, levels and the buildings a road
 * takes work as for one road. One validation, one log entry and one undo
 * record, and refused whole when either road is or the treasury cannot pay
 * for both (`previewBuildRoadPair`).
 */
const BuildRoadPair = roadCommand(previewBuildRoadPair, (state, plan) => buildRoadPair(state.roads, terrainOf(state.seed), plan));

/**
 * A whole street grid: the rectangle from `payload.origin` along to
 * `payload.along` and across to `payload.across`, blocks `payload.depth` by
 * `payload.width` metres between road edges, of road type `payload.type`.
 * See roads/grid.ts. A grid is built whole or refused whole, with the
 * street the refusal came from. It never demolishes: one whose streets
 * would cover a building's ground is refused, so it is drawn on open ground
 * and may cross or join streets only where no building stands (M4-09). Its
 * price, its cost alone, is checked first, before any street.
 */
const BuildRoadGrid: CommandDef = {
  validate: (state, command) => {
    const preview = previewBuildRoadGrid(state, command.payload);
    if (!preview.ok) return preview.reason;
    if (preview.problem !== null) return gridProblemReason(preview.plan, preview.problem);
    return preview.refusal;
  },
  apply: (state, command) => void buildGrid(state, command),
  // The step builds the grid once with the journal open, and takes it back
  // if a street is refused or it would clear a building, rather than
  // running `validate`'s rehearsal and building it again.
  applyIfValid: (state, command) => buildGrid(state, command),
};

/** Checks, builds and charges a `BuildRoadGrid` in one build: null once applied, or the reason, with the network as it was. */
function buildGrid(state: SimState, command: Command): string | null {
  const lock = payloadTypeLock(state, command.payload);
  if (lock !== null) return lock;
  const result = planRoadGrid(state.roads, terrainOf(state.seed), command.payload);
  if (!result.ok) return result.reason;
  const price = result.plan.cost - grantFor(state, result.plan.type.index, result.plan.cost);
  const refusal = spendingRefusal(state, price);
  if (refusal !== null) return refusal;
  const built = buildGridOnOpenGround(state, result.plan);
  if (!built.ok) return built.reason;
  if (price !== 0) moveMoney(state, undoLine(command.type), price);
  recordRoadUndo(state, command, built.ops, price, 0);
  return null;
}

/**
 * Removes the segments in `payload.segments`, or the stretch of each that
 * `payload.sections` names, and every node they leave with no segments.
 * See roads/edit.ts. Its plan's demolition less its refund goes on the
 * demolition line; a bulldoze whose refund is the larger pays in. The
 * buildings on the road's cells go with it, at their compensation.
 */
const BulldozeRoad = roadCommand(previewBulldozeRoad, (state, plan) => bulldozeRoad(state.roads, terrainOf(state.seed), plan));

/**
 * Changes the segments in `payload.segments` to road type `payload.type` in
 * place, or reverses one-ways given their own type. See roads/edit.ts. Its
 * plan's cost goes on the construction line, and the compensation for the
 * buildings a wider road takes on the compensation line.
 */
const UpgradeRoad = roadCommand(previewUpgradeRoad, (state, plan) => upgradeRoad(state.roads, terrainOf(state.seed), plan));

/**
 * Switches the junction at node `payload.node`, which stands at `payload.x`
 * and `payload.z`, to `payload.type`: "signals"
 * for traffic lights, "priority" for yield signs on every road (M5.7-20,
 * roads/junctions.ts), or "mainRoad" for a main road along the two segments
 * `payload.main`, which the others yield to (M6-25, roads/main-road.ts). Refused where the roads make no junction that can
 * have either. Free, with an undo record like a road command's, so Undo
 * after it does not take back the road built before it.
 */
const SetJunction: CommandDef = {
  validate: (state, command) => {
    const plan = planSetJunction(state.roads, command.payload);
    return plan.ok ? null : plan.reason;
  },
  apply: (state, command) => {
    const plan = planSetJunction(state.roads, command.payload);
    if (plan.ok) undoable(state, command, 0, 0, () => setJunction(state.roads, plan.node, plan.choice));
  },
};

/**
 * Takes back the sender's newest road, zoning or plan command that has not
 * been undone, and the money it moved. It carries no target, so the payload is
 * ignored. See undo.ts.
 */
const Undo: CommandDef = {
  validate: (state, command) => {
    // A command the step will hold is checked in full when it applies.
    if (waitsForCells(state, command)) return hasUndo(state, command.playerId) ? null : "Nothing to undo";
    const result = planUndo(state, command.playerId);
    return result.ok ? null : result.reason;
  },
  apply: (state, command) => {
    const result = planUndo(state, command.playerId);
    if (result.ok) applyUndo(state, result.indices);
  },
  // Checking an undo that puts roads back costs about what applying it
  // does, so the step plans it once.
  applyIfValid: (state, command) => {
    const result = planUndo(state, command.playerId);
    if (!result.ok) return result.reason;
    applyUndo(state, result.indices);
    return null;
  },
};

/**
 * Paints zone `payload.zone` at density `payload.density` on every open
 * cell whose centre lies in one of `payload.rects`, or clears them when the
 * zone is "none". Free and instant, and it leaves whatever stands on the
 * cells alone (PRD, "Rezoning"). See zoning/zone.ts. Its undo record holds
 * what each cell held before (zoning/zone-undo.ts). Never refused for
 * money: a city past its overdraft can still zone, and recovers by growing
 * (M4-03).
 */
const ZoneCells: CommandDef = {
  validate: (state, command) => {
    // A command the step will hold is checked in full when it applies.
    // Checking the cells now would walk the rest of the change in one go.
    if (waitsForCells(state, command)) return checkZoneCellsPayload(command.payload);
    return checkZoneCells(state, command.payload);
  },
  apply: (state, command) => void zoneCells(state, command),
  // Finding the cells is the whole cost, so the step does it once.
  applyIfValid: (state, command) => zoneCells(state, command),
};

/** Paints as `zoneCellsIfValid` does and keeps the sender's undo record. */
function zoneCells(state: SimState, command: Command): string | null {
  let zones: Int32Array = NO_JOURNALS;
  let painted = { zone: 0, density: 0 };
  const reason = zoneCellsIfValid(state, command.payload, (slots, zone, density) => {
    zones = journalPaint(state.roads, state.cells, slots);
    painted = { zone, density };
  });
  if (reason === null) {
    const stroke = strokeOf(command.payload);
    // Free, so it moved nothing. Last, where the version 31 migration puts it.
    const record = { playerId: command.playerId, entry: logLength(state), type: command.type, ops: [], zones, painted };
    recordUndo(state, stroke === undefined ? { ...record, spent: 0, took: 0 } : { ...record, stroke, spent: 0, took: 0 });
  }
  return reason;
}

/**
 * Clears the buildings in `payload.buildings`, each named by its id and its
 * lot's first cell as the player saw them, and refuses the whole command if
 * any changed since. See buildings/bulldoze.ts. Charged at the eminent
 * domain price on the compensation line, and refused when the treasury
 * cannot pay it (M4-09). No undo record: the grower owns buildings, and
 * undo never brings one back.
 */
const BulldozeBuilding: CommandDef = {
  validate: (state, command) => {
    const result = planBulldozeBuildings(state, command.payload);
    return result.ok ? result.refusal : result.reason;
  },
  apply: (state, command) => void clearBuildings(state, command),
  // Checking 1,000 buildings costs as much as clearing them, so the step does it once (issue #162).
  applyIfValid: (state, command) => clearBuildings(state, command),
};

/** Checks, charges and clears a `BulldozeBuilding` in one pass: null once applied, or the reason, with state as it was. */
function clearBuildings(state: SimState, command: Command): string | null {
  const result = planBulldozeBuildings(state, command.payload);
  if (!result.ok) return result.reason;
  if (result.refusal !== null) return result.refusal;
  chargeClears(state, command.playerId, result);
  bulldozeBuildings(state, result.ids);
  return null;
}

/**
 * Sets one zone's development charge, `payload.zone` one of the five zones
 * and `payload.rate` whole dollars per square metre of floor space a new
 * building adds (M4-08, economy/charges.ts). Refused outside the zone's
 * range in economy.json. Costs nothing and has no undo record, like
 * `SetSpeed`: the player sets it back with another.
 */
const SetDevelopmentCharge: CommandDef = {
  validate: (_state, command) => {
    const result = chargePayload(command.payload);
    return typeof result === "string" ? result : null;
  },
  apply: (state, command) => {
    const result = chargePayload(command.payload);
    if (typeof result !== "string") setDevelopmentCharge(state, result);
  },
};

/**
 * Sets one zone's tax rate, `payload.zone` one of the four sliders and
 * `payload.rate` a fraction, 0.01 for one percent (M4-07,
 * economy/tax-rates.ts). Refused outside the slider's range in
 * economy.json. Costs nothing and has no undo record, like
 * `SetDevelopmentCharge`: the player sets it back with another.
 */
const SetTaxRate: CommandDef = {
  validate: (_state, command) => {
    const result = taxRatePayload(command.payload);
    return typeof result === "string" ? result : null;
  },
  apply: (state, command) => {
    const result = taxRatePayload(command.payload);
    if (typeof result !== "string") setTaxRate(state, result);
  },
};

/**
 * Sets the city's one bus fare, `payload.cents` whole cents a trip (M6-12,
 * economy/fares.ts). Refused outside 0 to the top of the range in
 * economy.json. Costs nothing and has no undo record, like `SetTaxRate`:
 * the player sets it back with another.
 */
const SetFare: CommandDef = {
  validate: (_state, command) => {
    const result = farePayload(command.payload);
    return typeof result === "string" ? result : null;
  },
  apply: (state, command) => {
    const result = farePayload(command.payload);
    if (typeof result !== "string") setFare(state, result);
  },
};

/**
 * Borrows `payload.principal` whole dollars over `payload.termMonths`, one
 * of the terms economy.json offers, at that term's rate (M4-11,
 * economy/loans.ts). The principal goes on the loans line. Refused with
 * every slot taken or past the credit limit. No undo record: the player
 * pays it back with `RepayLoan`.
 */
const TakeLoan: CommandDef = {
  validate: (state, command) => checkTakeLoan(state, command.payload),
  apply: (state, command) => {
    const result = takeLoanPayload(command.payload);
    if (typeof result !== "string") takeLoan(state, result);
  },
};

/**
 * Pays off loan `payload.loan`, named by its id, early: its balance on the
 * repayment line, and the loan closed (M4-11, economy/loans.ts). Refused
 * when the treasury cannot cover the balance (economy/spend.ts). No undo
 * record.
 */
const RepayLoan: CommandDef = {
  validate: (state, command) => checkRepayLoan(state, command.payload),
  apply: (state, command) => repayLoan(state, command.payload),
};

/**
 * Places a landmark, `payload.landmark` an id from economy.json, on the lot
 * that starts at the cell `payload.segment`, `payload.side` and
 * `payload.place` name and runs toward the segment's node B, or toward
 * node A with `payload.dir` 1 (M4-13, buildings/landmarks.ts). Refused
 * before its unlock, while one of the kind stands, off a road, where a
 * cell of its lot is not free, and when the treasury cannot pay its price,
 * which goes on the construction line. Its cells leave the zoning. No undo
 * record: like a building, it is cleared with the bulldozer.
 */
const PlaceLandmark: CommandDef = {
  validate: (state, command) => {
    const result = planPlaceLandmark(state, command.payload);
    return result.ok ? result.plan.refusal : result.reason;
  },
  apply: (state, command) => {
    const result = planPlaceLandmark(state, command.payload);
    if (result.ok && result.plan.refusal === null) placeLandmark(state, result.plan);
  },
};

/**
 * Places a bus stop at the point `payload.x`, `payload.z` (M6-03,
 * transit/stops.ts): snapped to the nearest ground road of kind road within
 * `stops.snapMetres`, and refused where there is none, on a ring, a bridge,
 * a tunnel, a ramp or an outside connection's road, within
 * `stops.spacingMetres` of another stop, at the cap, and when the treasury
 * cannot pay its price, which goes on the construction line. No undo
 * record: a stop is taken away with `RemoveStop`.
 */
const PlaceStop: CommandDef = {
  validate: (state, command) => {
    const result = planPlaceStop(state, command.payload);
    return result.ok ? result.plan.refusal : result.reason;
  },
  apply: (state, command) => {
    const result = planPlaceStop(state, command.payload);
    if (result.ok && result.plan.refusal === null) placeStop(state, result.plan);
  },
};

/**
 * Places a bus station (M6-23, transit/stations.ts), `payload.station` a
 * kind from economy.json's `busStations`, on the lot that starts at the
 * cell `payload.segment`, `payload.side` and `payload.place` name, as a
 * landmark is placed, with its stop on the road the lot fronts. Refused off
 * a road a stop may stand on, where a cell of its lot is not free, with
 * every stop id taken, and when the treasury cannot pay its price, which
 * goes on the construction line. No undo record: it is cleared with
 * `BulldozeBusStation` or the bulldozer.
 */
const PlaceBusStation: CommandDef = {
  validate: (state, command) => {
    const result = planPlaceBusStation(state, command.payload);
    return result.ok ? result.plan.refusal : result.reason;
  },
  apply: (state, command) => {
    const result = planPlaceBusStation(state, command.payload);
    if (result.ok && result.plan.refusal === null) placeBusStation(state, result.plan);
  },
};

/** The `BulldozeBuilding` that clears the bus station a `BulldozeBusStation` names, or why there is none. */
function stationClear(state: SimState, command: Command): Command | string {
  const result = planBulldozeBusStation(state, command.payload);
  return result.ok ? { ...command, type: "BulldozeBuilding", payload: { buildings: [result.seen] } } : result.reason;
}

/**
 * Clears the bus station `payload.building`, by its building id (M6-23), as
 * `BulldozeBuilding` clears a landmark: its demolition less the refund
 * share of its price, on the compensation line. Its stop goes with it, out
 * of every line through it. No undo record.
 */
const BulldozeBusStation: CommandDef = {
  validate: (state, command) => {
    const clear = stationClear(state, command);
    return typeof clear === "string" ? clear : (BulldozeBuilding.validate(state, clear) as string | null);
  },
  apply: (state, command) => {
    const clear = stationClear(state, command);
    if (typeof clear !== "string") clearBuildings(state, clear);
  },
};

/** Removes the bus stop `payload.stop`, by its id (M6-03), and takes it out of every line that has it (M6-04). Refused for a bus station's stop (M6-23). Free, nothing comes back, and no undo record. */
const RemoveStop: CommandDef = {
  validate: (state, command) => {
    const result = planRemoveStop(state, command.payload);
    return result.ok ? null : result.reason;
  },
  apply: (state, command) => {
    const result = planRemoveStop(state, command.payload);
    if (!result.ok) return;
    removeStop(state, result.id);
    dropStopsFromLines(state, [result.id]);
  },
};

/**
 * Makes a bus line (M6-04, transit/lines.ts) through `payload.stops`, 2 to
 * `lines.maxStops` stop ids, none twice but the first as the last, which
 * makes a loop, named `payload.name` or "Line N". It takes the first of the
 * fixed colours the fewest lines use and starts with one bus, charged on
 * the construction line. Refused at `lines.max` lines and when the
 * treasury cannot pay for the bus. No undo record.
 */
const CreateLine: CommandDef = {
  validate: (state, command) => {
    const result = planCreateLine(state, command.payload);
    return result.ok ? null : result.reason;
  },
  apply: (state, command) => {
    const result = planCreateLine(state, command.payload);
    if (result.ok) createLine(state, result.plan);
  },
};

/** One of the line edits (M6-04): checked and applied by `planLineEdit` under the command's own type. No undo record. */
function lineEdit(type: string): CommandDef {
  return {
    validate: (state, command) => {
      const result = planLineEdit(state, type, command.payload);
      return result.ok ? null : result.reason;
    },
    apply: (state, command) => {
      const result = planLineEdit(state, type, command.payload);
      if (result.ok) editLine(state, result.edit);
    },
  };
}

/** Replaces line `payload.line`'s stops with `payload.stops`, under `CreateLine`'s rules (M6-04). */
const SetLineStops = lineEdit("SetLineStops");
/** Sets how many buses line `payload.line` runs, 1 to `lines.mostBuses`: each added costs `lines.busPrice`, and one taken away gives nothing back (M6-04). */
const SetLineBuses = lineEdit("SetLineBuses");
/** Renames line `payload.line` to `payload.name`, under a road type's rules for names (M6-04). */
const RenameLine = lineEdit("RenameLine");
/** Sets line `payload.line`'s colour to `payload.colour`, 0 to `lines.colours` - 1 (M6-04). */
const SetLineColour = lineEdit("SetLineColour");

/** Deletes line `payload.line` (M6-04). Its buses give nothing back. */
const DeleteLine: CommandDef = {
  validate: (state, command) => {
    const result = planDeleteLine(state, command.payload);
    return result.ok ? null : result.reason;
  },
  apply: (state, command) => {
    const result = planDeleteLine(state, command.payload);
    if (result.ok) deleteLine(state, result.id);
  },
};

/**
 * Keeps the stops a command's change of roads removed on its undo record,
 * when the command left one (`followStops`), so its undo puts them back. A
 * command with no record of its own, an `Undo` itself, keeps nothing. Every
 * line that ran through them loses them either way, and the record keeps
 * the places they had in the lines (M6-04).
 */
function keepLostStops(state: SimState, command: Command, lost: StopRow[]): void {
  if (lost.length === 0) return;
  const places = dropStopsFromLines(state, lost.map((row) => row.id));
  const last = state.undo.length - 1;
  const record = state.undo[last];
  if (!record || record.playerId !== command.playerId || record.entry !== logLength(state) || record.type !== command.type) return;
  state.undo = [...state.undo.slice(0, last), { ...record, stops: lost, ...(places.length > 0 ? { lines: places } : {}) }];
}

/** Every command type the sim accepts, by name. */
export const COMMANDS: Readonly<Record<string, CommandDef>> = Object.freeze({
  NoOp,
  SetSpeed,
  BuildRoad,
  BuildRoadGrid,
  BuildRoadPair,
  BulldozeRoad,
  UpgradeRoad,
  SetJunction,
  Undo,
  ZoneCells,
  BulldozeBuilding,
  SetDevelopmentCharge,
  SetTaxRate,
  SetFare,
  TakeLoan,
  RepayLoan,
  PlaceLandmark,
  CreatePlan,
  RenamePlan,
  DeletePlan,
  AddPlanItems,
  RemovePlanItems,
  SetPlanReserved,
  BuildPlan,
  RunTestJob,
  CreateRoadType,
  DeleteRoadType,
  PlaceStop,
  RemoveStop,
  PlaceBusStation,
  BulldozeBusStation,
  CreateLine,
  SetLineStops,
  SetLineBuses,
  RenameLine,
  SetLineColour,
  DeleteLine,
});

/** Checks a command against the current state without changing anything. */
export function validateCommand(state: SimState, command: Command): CommandResult {
  const def = commandDef(command);
  if (typeof def === "string") return { ok: false, reason: def };
  const reason = def.validate(state, command);
  return reason === null ? { ok: true } : { ok: false, reason };
}

/**
 * The definition of a command's type, or why the command is malformed
 * whatever the state. `checkPayload` false skips proving the payload is
 * plain JSON, for a queued command: `enqueue` made its payload by a JSON
 * round trip, and a save's queue decodes to a plain tree. The proof writes
 * the whole payload out, 2 ms for a `BulldozeBuilding` at its cap, which
 * the step need not pay again (issue #162).
 */
function commandDef(command: Command, checkPayload = true): CommandDef | string {
  if (!Number.isSafeInteger(command.seq) || command.seq < 0) return "seq must be a non-negative integer";
  if (typeof command.playerId !== "string" || command.playerId === "") return "playerId is required";
  // A host passes on whatever a port or socket delivered, so `type` may be
  // anything. Without this check a one-item array such as ["NoOp"] would be
  // looked up as "NoOp", applied and logged with a type no save can load.
  if (typeof command.type !== "string") return "type must be a string";
  const def = Object.hasOwn(COMMANDS, command.type) ? COMMANDS[command.type] : undefined;
  if (!def) return `unknown command type "${command.type}"`;
  if (checkPayload && !isJsonSafe(command.payload)) return "payload must be plain JSON data";
  return def;
}

/**
 * Whether `copyPayload` can copy the payload. A worker port can deliver a
 * BigInt or an object that contains itself, and JSON refuses both by
 * throwing, which would leave the sender without an answer.
 */
function isJsonSafe(payload: unknown): boolean {
  try {
    JSON.stringify(payload);
    return true;
  } catch {
    return false;
  }
}

// A JSON round trip, so the queued payload is plain data the sender can no
// longer change, and it records and replays exactly as it was applied.
function copyPayload(payload: unknown): unknown {
  return payload === undefined ? undefined : JSON.parse(JSON.stringify(payload));
}

/**
 * Commands that read which cells are open, and so would walk the whole of a
 * change of roads still settling in one go, far past the tick budget (M2
 * review, #147): painting zoning reads the open cells, and clearing a
 * building or placing a landmark reads its lot's columns. An `Undo` whose record puts roads back
 * reads what ground they would take, and waits too; any other undo does
 * not.
 */
const CELL_READERS: ReadonlySet<string> = new Set(["ZoneCells", "BulldozeBuilding", "PlaceLandmark", "PlaceBusStation", "BulldozeBusStation"]);

/**
 * Commands that wait behind their sender's waiting command, so they keep
 * their order with it: a stroke after a stroke, a clear after a clear, and
 * an undo, which must take back the stroke the player just made and not the
 * change before it. Anything else goes on: a road command, since a stroke
 * names ground and paints whatever roads it finds when it applies, as it
 * would after another player's road, and `SetSpeed` and `NoOp`, so a player
 * can still pause. A backlog is then strokes, clears and undos, which apply
 * at most `cellCommandsPerTick` a tick, and not road commands piled up
 * behind them, which would all apply in one step (M2 review, #147).
 */
const WAIT_BEHIND: ReadonlySet<string> = new Set(["ZoneCells", "BulldozeBuilding", "PlaceLandmark", "PlaceBusStation", "BulldozeBusStation", "Undo"]);

/**
 * Whether the step holds `command` until the cells settle on
 * `state.cellsReadyAt`, with its sender's later strokes, clears and undos
 * (`WAIT_BEHIND`). Other players' commands go on, so one player's stroke
 * holds up no one else. From state alone, so a
 * replay applies it on the tick it was logged. A paused game has no tick to
 * wait for and applies it at once, walking whatever is left: nothing moves
 * while paused, so the walk holds nothing up.
 */
export function waitsForCells(state: SimState, command: Pick<Command, "type" | "playerId">): boolean {
  if (state.speed === 0 || cellsSettled(state)) return false;
  return readsCells(state, command);
}

/**
 * Whether `command` reads which cells are open: a stroke, a clear of
 * buildings, or an undo that puts roads back. One step applies at most
 * `cellCommandsPerTick` of them, so a backlog that built up while a change
 * settled lands over several steps, not in one.
 */
function readsCells(state: SimState, command: Pick<Command, "type" | "playerId">): boolean {
  return CELL_READERS.has(command.type) || (command.type === "Undo" && undoReadsCells(state, command.playerId));
}

/**
 * Most commands the queue holds before `submit` refuses more. One step must
 * not apply more than a log page, or entries would leave live state before
 * the host reads them after that step.
 */
export const MAX_PENDING_COMMANDS = LOG_PAGE_SIZE;

/**
 * Validates a command and queues it to apply at the next `step`. The only
 * way to change city state from outside the sim.
 */
export function submit(state: SimState, command: Command): CommandResult {
  if (state.pending.length >= MAX_PENDING_COMMANDS) {
    return { ok: false, reason: `too many commands this tick, at most ${MAX_PENDING_COMMANDS}` };
  }
  const result = validateCommand(state, command);
  if (result.ok) enqueue(state, command);
  return result;
}

/**
 * Queues a command without checking it. Internal to the sim: replay uses it
 * for log entries, which `applyPending` checks again anyway.
 */
export function enqueue(state: SimState, command: Command): void {
  state.pending.push({
    seq: command.seq,
    playerId: command.playerId,
    type: command.type,
    payload: copyPayload(command.payload),
  });
}

/**
 * Applies queued commands in the order they were submitted and records each
 * one in the activity log. Each is checked again first, because an earlier
 * command in the same tick may have made it invalid. Those are dropped, not
 * recorded, and returned with the reason, so the host can tell their
 * senders. A command with `applyIfValid` is checked and applied in one
 * pass.
 *
 * The zoning cells are brought up to date with the roads before the first
 * command and after each one (zoning/cell-index.ts), so the cells of a
 * removed road are read before it goes. A big change settles over the next
 * few ticks (`stepCells`). A command that reads the cells while one does
 * waits for it, and its sender's later strokes, clears and undos wait too,
 * in order (`waitsForCells`): they stay queued for a later step. The buildings follow each time
 * (buildings/upkeep.ts): the ones whose ground went are removed on the
 * command's tick, and the ones a new road blocks once the cells settle.
 */
export function applyPending(state: SimState): DroppedCommand[] {
  const queue = state.pending;
  state.pending = [];
  const dropped: DroppedCommand[] = [];
  if (queue.length > 0) {
    stepCells(state);
    keepBuildings(state);
  }
  // Players with a command waiting for the cells, whose later commands wait behind it.
  const waiting = new Set<string>();
  const held: Command[] = [];
  for (const command of queue) {
    // Past `cellCommandsPerTick` cell readers this tick, the rest wait for the next. Not while paused.
    const reads = readsCells(state, command);
    const counted = reads && state.speed !== 0;
    const full = counted && state.cellReads >= ZONING_BALANCE.cellCommandsPerTick;
    if ((waiting.has(command.playerId) && WAIT_BEHIND.has(command.type)) || full || waitsForCells(state, command)) {
      waiting.add(command.playerId);
      held.push(command);
      continue;
    }
    const def = commandDef(command, false);
    const treasury = state.budget.treasury;
    startTravelWatch(state);
    startTrafficWatch(state);
    startStopWatch(state);
    let reason: string | null;
    if (typeof def === "string") reason = def;
    else if (def.applyIfValid) reason = def.applyIfValid(state, command);
    else {
      reason = def.validate(state, command);
      if (reason === null) def.apply(state, command);
    }
    endTravelWatch(state, reason === null);
    refactorJunctions(state, endTrafficWatch(state, reason === null));
    // Every stop on a road the command removed or changed follows it, or goes with it (M6-03).
    const lost = followStops(state, reason === null);
    keepLostStops(state, command, lost);
    // A station whose stop went with its road, its lot still standing, goes too (M6-23).
    if (lost.some((row) => row.building !== undefined)) removeStrandedStations(state, lost);
    if (reason !== null) {
      dropped.push({ seq: command.seq, playerId: command.playerId, type: command.type, reason });
    } else {
      // Counted once applied, so a replay, which never sees a dropped command, counts the same.
      if (counted) state.cellReads++;
      stepCells(state);
      keepBuildings(state);
      // Everything the command moved, the compensation for the buildings it took included (M4-09), so the log can name who spent it.
      recordEntry(
        state,
        { tick: state.tick, seq: command.seq, playerId: command.playerId, type: command.type, payload: command.payload },
        treasury - state.budget.treasury,
      );
    }
  }
  state.pending = held;
  return dropped;
}
