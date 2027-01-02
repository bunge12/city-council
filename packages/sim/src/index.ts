// Public entry for the sim package. Client and server import the sim only
// through this file. Lint enforces it.

/** Game time advanced by one sim tick at 1x, in milliseconds. */
export const TICK_MS = 100;

/** Name and version of the sim, shown by the placeholder page. */
export function simInfo(): { name: string; tickMs: number } {
  return { name: "city-council sim", tickMs: TICK_MS };
}

export { SNAPSHOT_VERSION, SPEEDS, captureState, createBareState, createCaptureBuffers, createState } from "./state";
export type { CaptureBuffers } from "./state";
export type { IndustryKind, SimState, Speed } from "./state";
export { COMMANDS, MAX_PENDING_COMMANDS, submit, validateCommand } from "./commands";
export type { Command, CommandDef, CommandResult, DroppedCommand } from "./commands";
export { BACKGROUND_SYSTEM, BUILDINGS_SYSTEM, CELLS_SYSTEM, COMMANDS_SYSTEM, SYSTEMS, TRAVEL_SYSTEM, step } from "./step";
export {
  BACKGROUND_JOB_KINDS,
  INLINE_JOBS,
  createJobs,
  dealParts,
  hashableJobs,
  isJobData,
  jobParts,
  jobsLandingNext,
  runJob,
  withJobOutputs,
} from "./jobs/jobs";
export type { BackgroundJobKind, JobArray, JobData, JobInFlight, JobParts, JobRunner, JobsState } from "./jobs/jobs";
export { JOBS_BALANCE } from "./jobs/balance";
export type { JobsBalance } from "./jobs/balance";
export { CAR_UNITS, OUTSIDE_DESTINATION, TRIP_CLASSES, tripTableBytes, tripTableData, tripZonesOf, tripsInput, tripsOf } from "./traffic/trips";
export {
  BACKWARD,
  FORWARD,
  MORNING_PEAK,
  TRAFFIC_DIRECTIONS,
  TRAFFIC_FIGURES,
  TRAFFIC_PERIODS,
  applyTrafficDelta,
  blendShareOf,
  checkTraffic,
  checkTrafficDelta,
  cityFreightDelay,
  createTraffic,
  landedPeriods,
  trafficDelta,
  trafficPartsLanded,
  trafficFreight,
  trafficVehicles,
  vehiclesOf,
  carsWorth,
  CARS_PER_TRUCK,
  trafficHolds,
  trafficLoad,
  loadOf,
  trafficRoadVolume,
  trafficRoutedTime,
  trafficIndex,
  trafficWorstLoad,
  directionLanes,
  trafficStamp,
  trafficCapacity,
  trafficTime,
  trafficSpill,
  SPILL_STEPS,
  trafficVolume,
  isRoadSegment,
  zoneFreightDelay,
} from "./traffic/traffic";
export type { LandedParts, TrafficDelta, TrafficPartsDelta, TrafficState } from "./traffic/traffic";
export { NO_ZONE, TRAFFIC_ZONES, TRAFFIC_ZONES_PER_SIDE, TRAFFIC_ZONE_SIZE, buildingTrafficZone, trafficZoneAt } from "./traffic/zones";
export { LOAD_UNITS, TRADE_FIGURES, TRADE_FLOWS, TRADE_GOODS, TRADE_SERIES, tradeIndex, tradeSample } from "./traffic/trade-figures";
export type { TradeFlow, TradeGood, TradeSample, TradeSeries } from "./traffic/trade-figures";
export { ASSIGNMENT_JOB, applyAssignment, assignPeriod, assignmentInput, assignmentPeriods, assignmentRoutes, checkAssignmentOutput, pairRoute, prepareAssignment, runAssignment, ZoneSearch } from "./traffic/assign";
export type { AssignmentInput, AssignmentOutput, AssignmentWork } from "./traffic/assign";
export { PERIODS, TRAFFIC_BALANCE } from "./traffic/balance";
export { AssignedRoutes, LOAD_GOODS, LOAD_MATERIALS, NO_PLACE, TRIP_HOME, TRIP_POPS_LIMIT, TRIP_POPS_PAIRS_LIMIT, TRIP_SHOPPING, TRIP_TO_WORK, assignedRoute, checkZonePair, segmentTrips, tripPops, tripPopsMany, zoneWalking } from "./traffic/routes";
export { SHOPPER_ORIGINS, WALKS_LIMIT, WALK_ZONES_LIMIT, zoneWalks } from "./traffic/walks";
export type { ZoneWalks } from "./traffic/walks";
export { RIDE_PAIRS_LIMIT, pairRides } from "./traffic/rides";
export type { PairRides } from "./traffic/rides";
export type { AssignedRoute, SegmentTrips, TripPops, TripPopsMany, TripQueryRefusal, ZoneWalking } from "./traffic/routes";
export { MODES, MODE_SERIES, modeSample } from "./traffic/modes";
export type { Mode, ModeSample, ModeSeries } from "./traffic/modes";
export type { ClassTrips, TripClass, TripTable, TripsInput } from "./traffic/trips";
export { DELAYED_JUNCTIONS, JUNCTION_TYPES } from "./traffic/balance";
export type { DelayedJunction, JunctionType } from "./traffic/balance";
export { junctionDelayAt, junctionSwitchAt } from "./traffic/junction-load";
export type { JunctionDelay, JunctionSwitch, MainRoadCost } from "./traffic/junction-load";
export {
  TRAVEL_ZONES,
  buildingTravelTime,
  buildingTravelZone,
  congestedBasis,
  prepareTravelTimes,
  travelTimesReady,
  travelZoneSources,
  zoneTravelTime,
} from "./travel-times";
export type { TravelGraph } from "./travel-times";
export type { System, SystemTimer } from "./step";
export { RNG_WORDS, nextFloat, nextInt, nextU32, seedRng } from "./rng";
export { LOG_LIVE_LIMIT, LOG_PAGE_SIZE, isLogEntry, logLength, readLog, readLogSpent } from "./log";
export type { LogEntry } from "./log";
export { TIME_BALANCE, gameDate, isMonthStart, isYearStart, yearDays } from "./calendar";
export type { GameDate, TimeBalance } from "./calendar";
export { fnv1a64, hashMirrored, hashState } from "./hash";
export { replay, replayFrom } from "./replay";
export { BALANCE_STAMP, replaysUnderThisBalance } from "./balance-stamp";
export { BUDGETS, BUDGET_INHERITED_UP_TO, BUDGET_INHERITED_WITHIN, BUDGET_RUNNER_SPEED, BUDGET_WARN_BELOW_HEADROOM, budgetFigure, judgeBudget } from "./budgets";
export type { BudgetFigure, BudgetRow, BudgetStatistic, BudgetTimings, RunnerSpeed } from "./budgets";
export { migrateState } from "./migrate";
export {
  SNAPSHOT_FORMAT_VERSION,
  SnapshotError,
  deserialize,
  readSnapshotHeader,
  serialize,
  serializeDetached,
  serializeDetachedSteps,
  serializeSteps,
} from "./snapshot";
export type { Snapshot, SnapshotBuffer, SnapshotErrorCode, SnapshotHeader, SnapshotSteps } from "./snapshot";
export { PROTOCOL_VERSION, parseToSimMessage } from "./protocol";
export type {
  CommandMessage,
  CommandResultMessage,
  DeltaMessage,
  FromSimMessage,
  JobReport,
  JobWorkerStatus,
  AskSegmentTripsMessage,
  AskTripPopsMessage,
  AskHomeCommuteMessage,
  HomeCommuteMessage,
  AskZoneWalkingMessage,
  ZoneWalkingMessage,
  AskZoneWalksMessage,
  AskPairRidesMessage,
  ZoneWalksMessage,
  PairRidesMessage,
  PlanRehearsalMessage,
  RehearsePlanMessage,
  SegmentTripsMessage,
  TripPopsMessage,
  RequestSnapshotMessage,
  SnapshotMessage,
  SystemTiming,
  ToSimMessage,
} from "./protocol";
export {
  TERRAIN_BALANCE,
  generateTerrain,
  hashTerrain,
  heightAt,
  isWaterAt,
  mapSize,
  slopeAt,
} from "./terrain/terrain";
export type { Terrain, TerrainBalance } from "./terrain/terrain";
export { terrainOf } from "./terrain/cache";
export { ZONING_BALANCE, checkZoningBalance } from "./zoning/balance";
export type { DensityBalance, ZoneBalance, ZoningBalance } from "./zoning/balance";
export { CELL_LEFT, CELL_RIGHT, DENSITY_NONE, ZONE_NONE, cellCountOf, cellSlot, placesAlong } from "./zoning/cells";
export type { CellRef, CellState } from "./zoning/cells";
export {
  CELL_BEND,
  CELL_NO_SIDEWALK,
  CELL_CUT,
  CELL_OFF_MAP,
  CELL_OPEN,
  CELL_ROAD,
  CELL_STEEP,
  CELL_TAKEN,
  CELL_WATER,
  cellAt,
  cellCorners,
  cellShapesInChunk,
  cellStatuses,
  cellsInBox,
  cellsInChunk,
  cellsSettled,
  cellsWalked,
  syncCells,
} from "./zoning/cell-index";
export type { CellIndex, CellInfo, ChunkCellShapes } from "./zoning/cell-index";
export { applyCellDelta, drainCellDelta, recordCellChanges } from "./zoning/delta";
export type { CellDelta } from "./zoning/delta";
export { ZONE_CLEAR, planZoneCells } from "./zoning/zone";
export { BUILDINGS_BALANCE, BUILDING_TYPES, CHAIN_GOODS, EDUCATION_LEVELS, JOB_KINDS, checkBuildingsBalance, isFactory, isPlant, typesFor } from "./buildings/balance";
export type { BuildingType, BuildingTypeBalance, BuildingsBalance, ChainGood, EducationLevel, EducationShares, JobKind } from "./buildings/balance";
export { buildingJobs, jobsByEducation, jobsByKind, jobsForLot, lotJobs } from "./buildings/jobs";
export type { JobsByEducation, JobsByKind } from "./buildings/jobs";
export { POPS_BALANCE, checkPopsBalance } from "./pops/balance";
export type { PopsBalance } from "./pops/balance";
export {
  NO_HOME,
  NO_WORK,
  POP_ALIVE,
  POP_LEVELS,
  POP_ROW_BYTES,
  SATISFACTION_MAX,
  NO_LEAVING,
  cutPeople,
  isPop,
  popCount,
  popIdLimit,
  popSizeCap,
  popWorkers,
  readPop,
  workersFor,
} from "./pops/pops";
export type { DisplacedMark, PopProfile, PopRow, PopState } from "./pops/pops";
export { DISPLACED_BY_CITY, DISPLACED_BY_NONE, DISPLACED_BY_OWNER, popDisplacedMark } from "./pops/pops";
export { displacementLoss, displacementView, expropriationGridAround, expropriationGridCells, expropriationGridOf, neighbourLoss, ownLoss } from "./pops/displacement";
export type { DisplacementView, ExpropriationGrid } from "./pops/displacement";
export { buildingPeople, homeCommute, jobsFilled, popsAtHome, popsAtWork, type HomeCommute } from "./pops/where";
export { applyPopDelta, countOccupancy, drainPopDelta, popDeltaProblem, recordPopChanges } from "./pops/delta";
export type { Occupancy, PopDelta } from "./pops/delta";
// The changes the systems that move people make. Exported for a host's
// tests, which play turnover before M3-11 builds it. UI code may not
// import them (eslint.config.js).
export { addPop, removePop, setPopDaysLow, setPopHousehold, setPopProfile, setPopSatisfaction, setPopSize, setPopWork } from "./pops/pops";
export type { NewPop } from "./pops/pops";
export { POPS_SYSTEM, popSlice } from "./pops/sweep";
export { ARRIVALS, ARRIVALS_SYSTEM, dayArrivals, drawProfile, drawSize } from "./pops/arrivals";
export { DISPLACED, DISPLACED_SYSTEM, placeDisplaced } from "./pops/displaced";
export { buildingReachesOutside, homeReachesOutside, homeRoomLeft, homeUnfilled, homesAndEmptyRoom, homesWithRoom, leastNewcomers, newcomerRoomLeft, reachableRoom, reachableRoomWith, unfilledHomesAllowed, whyNoNewcomers } from "./pops/room";
export { JOBS, JOBS_SYSTEM, jobWeight, matchJobs, partThatFits } from "./pops/matching";
export { SATISFACTION, SATISFACTION_SYSTEM, commuteLoss, commuteSeconds, dayDepartures, homeStreetLoad, jobFits, jobTarget, satisfactionTarget, streetLoss, targetAfterTax, taxLosses, stepScore, updateSatisfaction } from "./pops/satisfaction";
export { TURNOVER, TURNOVER_SYSTEM, dayChances, turnOver, turnoverEvent } from "./pops/turnover";
export type { DayChances, TurnoverEvent } from "./pops/turnover";
export { countZoneJobs, countZoneJobsWith, jobsUpToLevel, openJobsFor, workplacesHeld, workplacesHeldBy } from "./pops/open-jobs";
export { zoneJobs } from "./pops/openings";
export type { ZoneJobs } from "./pops/open-jobs";
export type { ReachableRoom } from "./pops/room";
export { DEMAND_BALANCE, checkDemandBalance } from "./demand/balance";
export type { DemandBalance } from "./demand/balance";
export {
  DEMAND,
  DEMAND_BARS,
  DEMAND_PARTS,
  DEMAND_SYSTEM,
  checkDemand,
  copyDemand,
  createDemand,
  demandTargets,
  spendingPower,
  moveDemand,
  waitingShares,
  type BarState,
  type DemandBar,
  type DemandInputs,
  type DemandState,
  type DemandTargets,
} from "./demand/demand";
export { WAITING_PART, demandPull } from "./demand/pull";
export { nodeReachesOutside, prepareOutside, segmentReachesOutside, segmentsReachingOutside } from "./roads/outside";
export { BUILDING_ABANDONED, BUILDING_ALIVE, BUILDING_FLAG_VALUES, BUILDING_LANDMARK, BUILDING_STATION, BUILDING_UNZONED, BUILDING_VACANT, buildingCount, buildingIdLimit, cityKindOf, homeRoom, isAbandoned, isBuilding, isLandmark, isStation, isVacant, readBuilding } from "./buildings/buildings";
export { VACANCY, VACANCY_SYSTEM, abandonedWaiting, buildingEmpty, checkVacancy, mayComeBack } from "./buildings/vacancy";
export { REDEVELOP, REDEVELOP_SYSTEM, checkRedevelopment, planRedevelopment, type RedevelopmentPlan } from "./buildings/redevelop";
export type { BuildingRow, BuildingState } from "./buildings/buildings";
export { findLot, lotOptions } from "./buildings/lots";
export { lotMarkAt, lotMarksInChunk } from "./buildings/lot-marks";
export type { Lot, LotOptions, LotProblem, LotResult } from "./buildings/lots";
export { GROWER_SYSTEM, cityPopulation, dayOf, extraChances, dayQuotas, dayWants, dueOnTick, fullDemandRate, holdsHomes, homesHeld, freeFrontCells, growthOnTick, residentsFor, zoneBar } from "./buildings/grower";
export { BUSINESS_OUTPUTS, CHARGE_ZONES, ECONOMY, ECONOMY_BALANCE_FILE, ECONOMY_SLIDERS, checkEconomyBalance, resolveEconomy } from "./economy/balance";
export type { ChargeZone, DevelopmentCharge, Economy, EconomyBalanceFile, EconomyPrice, EconomyPriceRange, EconomyRate, EconomyShare, EconomySlider, LoanOffer, PriceIndex } from "./economy/balance";
export {
  buildingFloorSpace,
  chargeOn,
  chargePayload,
  chargeShareAt,
  chargeShares,
  chargeZoneOf,
  payDevelopmentCharge,
  type SetDevelopmentChargePayload,
} from "./economy/charges";
export { setTaxRate, taxPressure, taxPressures, taxRateIndex, taxRatePayload, type SetTaxRatePayload } from "./economy/tax-rates";
export { busTripsPerDay, busesCostPerDay, faresPerYear, farePayload, lineCostPerDay, lineRidersLanded, setFare, stopsUpkeepPerYear, type SetFarePayload } from "./economy/fares";
export { floorSpaceOf, propertyValue, propertyValueOf, propertyValues, type FloorSpace } from "./economy/value";
export {
  BUDGET_SYSTEM,
  CHARGE_LINES,
  INCOME_LINES,
  LEDGER_LINES,
  LINE,
  TAX_LINES,
  checkBudget,
  copyBudget,
  dailyShare,
  expensesOf,
  fundCity,
  incomeOf,
  isIncome,
  sameBudget,
  taxIncomeOf,
  type BudgetState,
  type LedgerLine,
} from "./economy/budget";
export {
  FREE_ITEM,
  ITEM_CURVED,
  ITEM_FIELDS,
  ITEM_GEOM,
  ITEM_GRID,
  ITEM_NONE,
  ITEM_REF,
  ITEM_REMOVE_BUILDING,
  ITEM_REMOVE_ROAD,
  ITEM_ROAD,
  ITEM_UPGRADE,
  PLAN_ALIVE,
  PLAN_RESERVED,
  checkPlans,
  createPlans,
  isItem,
  isPlan,
  planIds,
  planItemCount,
  planItems,
  planName,
  planPlayer,
  readItem,
  readPlan,
  sameItemRow,
  type ItemRow,
  type PlanRow,
  type PlanState,
  type PlanView,
} from "./plans/plans";
export {
  PLAN_COMMAND_TYPES,
  type PlanItemInput,
  type PlanRemoveBuildingInput,
  type PlanRemoveRoadInput,
  type PlanRoadInput,
  type PlanUpgradeInput,
} from "./plans/commands";
export type { PlanChange, PlanJournal } from "./plans/journal";
export type { PlanBuilt } from "./plans/build";
export { cellReserved, hasReserved, reservedCells, reservedPieces, reservedSlots } from "./plans/reserve";
export {
  ITEM_BUILDING_GONE,
  ITEM_ROAD_GONE,
  ITEM_STRETCH_TAKEN,
  previewBuildRoadGrid,
  buildingsMatter,
  nothingToBuild,
  planBuildRefusal,
  previewDraft,
  previewPlan,
  pricePlan,
  rehearseDraft,
  rehearsePlan,
  type ConstructionLine,
  type GrantLine,
  type PlanBuilding,
  type PlanItemCheck,
  type PlanItemKind,
  type PlanPreview,
  type PlanRehearsal,
} from "./plans/preview";
export { ROAD_CUSTOM_TYPES, ROAD_PLANS, type RoadPlanBalance } from "./roads/balance";
export { COST_SHARING, DENSITY_UNLOCKS, MILESTONES, ROAD_TYPE_UNLOCKS, UNLOCKS, checkProgressionBalance, unlockMilestone, type CostSharing, type Milestone, type Unlock } from "./progression/balance";
export {
  CREDITED,
  PROGRESSION,
  checkMilestones,
  creditMilestones,
  grantFor,
  isUnlocked,
  programFor,
  roadTypeLock,
  lockNote,
  milestoneLabel,
  unlocksAt,
  milestonesAt,
  milestonesReached,
  sameMilestones,
  unlockName,
} from "./progression/milestones";
export {
  LANDMARKS,
  findLandmark,
  landmarkClearing,
  landmarkIds,
  landmarkKind,
  landmarkStage,
  landmarkStages,
  landmarkUpkeepPerYear,
  planPlaceLandmark,
} from "./buildings/landmarks";
export type { LandmarkPlan, LandmarkPlanResult, PlaceLandmarkPayload } from "./buildings/landmarks";
export type { BusStationKind, Landmark } from "./economy/balance";
export { available, costsReason, formatMoneyFull, formatMoneyShort, spendingRefusal } from "./economy/spend";
export {
  LOAN_FIELDS,
  LOAN_STRIDE,
  checkLoans,
  creditLeft,
  creditLimit,
  debtOf,
  lastYearTaxIncome,
  loanAt,
  loanCount,
  loanRefusal,
  loansOf,
  monthInterest,
  monthlyRepayment,
  type Loan,
  type TakeLoanPayload,
} from "./economy/loans";
export { UPKEEP_SYSTEM, buildingUpkeepPerYear, chargeUpkeep, otherSpendingPerYear, recountRoadUpkeep, roadUpkeepPerYear, segmentUpkeepPerYear } from "./economy/upkeep";
export { TAX_SYSTEM, buildingFreightDelay, buildingImportCut, buildingTaxByLine, buildingTaxPerYear, businessTaxOf, collectTax, freightOutputShare, outsideShare, residentialTaxOf, residentsSpending, shopSalesPerJob, soldShare, type BusinessTaxTerms, type JobsFilled, type JobsFilledIn, type TaxByLine } from "./economy/tax";
export { areaBudget, blockBudget, blockBudgets, blockBudgetsWith, budgetAreasOfSlots, chunkBudget, type AreaBudget, type BlockBudgets } from "./economy/block-budget";
export { LAND_VALUE_BALANCE, LAND_VALUE_MAX, checkLandValueBalance } from "./landvalue/balance";
export type { Falloff, IndustrySource, LandValueBalance } from "./landvalue/balance";
export { createCentre, type CentreState } from "./landvalue/centre";
export { prepareWaterMap } from "./landvalue/water";
export {
  HISTORY_LENGTH,
  MONEY_SERIES,
  STATS_SYSTEM,
  STAT_TOTALS,
  YEAR_COUNTS,
  applyStatsDelta,
  averageCommute,
  createStats,
  encodeStatsDelta,
  historyOf,
  statsDeltaProblem,
  recountTotals,
  sampleCount,
  type StatTotals,
  type StatsDelta,
  type StatsState,
  type MoneySample,
  type MoneySeries,
  type YearCount,
  type YearCounts,
} from "./stats/stats";
export { LAND_VALUE_SYSTEM, falloff, findCentre, landValueAt, landValueAtPoint, landValuesOfShapes, nextMonth, type LandValue } from "./landvalue/land-value";
export { NO_BUILDING, buildingChunk, buildingGround, buildingInfo, buildingOnSlot, buildingsInChunk, buildingsOnSlots, cellBuildings, zonedUpTo, type BuildingGround } from "./buildings/where";
export type { BuildingInfo } from "./buildings/where";
export {
  BUILDING_CHANGED,
  bulldozeClears,
  gridEffects,
  gridClears,
  gridClearsReason,
  gridRehearsal,
  planBulldozeBuildings,
  previewBuildRoad,
  previewBuildRoadPair,
  previewBulldozeRoad,
  previewUpgradeRoad,
  upgradeCapReason,
  roadEffects,
  roadClears,
  roadPrice,
  seeBuilding,
  upgradeClears,
} from "./buildings/bulldoze";
export type { BuildingSeen, BuildingsInTheWay, RoadEffects, RoadPreview, BulldozeBuildingPayload, FilledIn, PeopleIn, Refusal } from "./buildings/bulldoze";
export {
  STOP_IN_USE,
  STOP_STATION,
  STOPS_BALANCE,
  isStationStop,
  stationStopOf,
  checkStops,
  createStops,
  isStop,
  nearestStopRoad,
  planPlaceStop,
  planRemoveStop,
  readStop,
  stopCount,
  stopRoadProblem,
  type StopPlan,
  type StopRow,
  type StopSpot,
  type StopState,
} from "./transit/stops";
export {
  BUS_STATIONS,
  busStationKind,
  lineCapProblem,
  linesAtStop,
  mostLinesAt,
  planBulldozeBusStation,
  planPlaceBusStation,
  type BusStationPlan,
  type BusStationPlanResult,
  type PlaceBusStationPayload,
} from "./transit/stations";
export {
  LINE_IN_USE,
  LINE_NAME_LENGTH,
  LINES_BALANCE,
  checkLineRow,
  checkLines,
  createLines,
  isLine,
  leastUsedColour,
  lineCount,
  lineDelta,
  lineIsLoop,
  lineRows,
  lineRunning,
  lineStops,
  readLine,
  withLines,
  type LinePlace,
  type LineRow,
  type LineState,
} from "./transit/lines";
export {
  checkLinePaths,
  createLinePaths,
  hopIndices,
  hopStops,
  lineBroken,
  linePathOf,
  linePathRows,
  linePathsFrom,
  lineRoundTrip,
  lineWait,
  readLinePath,
  type LinePathRow,
  type LinePathState,
} from "./transit/line-paths";
export { checkBusTrips, createBusTrips, hopRiders, type BusTripState } from "./transit/bus-trips";
export { bikeTrips, buildBikeGraph, checkBikeTrips, createBikeTrips, rideableLevel, type BikeTripState } from "./traffic/cycling";
export { checkLineCrowds, createLineCrowds, lineCrowding, lineExtraWait, lineLoad, type LineCrowdState, type LineLoad } from "./transit/crowding";
export { NO_COMPENSATION, applyExpropriationDelta, checkExpropriations, compensationFor, expropriationDelta, expropriationTicks } from "./economy/compensation";
export type { Compensation, CountIn, Expropriation, ExpropriationDelta } from "./economy/compensation";
export { applyBuildingDelta, drainBuildingDelta, recordBuildingChanges } from "./buildings/delta";
export type { BuildingDelta } from "./buildings/delta";
export type { ZoneCellsPayload, ZonePlan, ZonePlanResult, ZonePoint, ZoneRect } from "./zoning/zone";
export { ROAD_BALANCE, ROAD_BUILD, ROAD_LEVELS, ROAD_LEVEL_COSTS, ROAD_TYPES, ROAD_WIDTH_CLASSES, classSlots, classWidth, deriveRoadType, roadRowProblems, roadTypeIndex } from "./roads/balance";
export { CUSTOM_TYPE_BASE, CUSTOM_TYPE_MAX, CUSTOM_TYPE_PREFIX, ROW_SLOTS, SLOT_CODES, checkRoadTypeTable, copyRoadTypeRows, createRoadTypeTable, customTypeCount, customTypeId, customTypeRow, customTypeRows, isCustomTypeIndex, isTypeNumber, roadTypeAt, roadTypeById, roadTypeFlags, roadTypeIndexOf, roadTypeOf, roadTypesOf } from "./roads/types";
export type { HasRoadTypes, RoadTypeFlags, RoadTypeRows, RoadTypeTable } from "./roads/types";
export { RING_NOT_CUSTOM, roadTypeUses } from "./roads/type-commands";
export { ROAD_KIND_UNLOCKS } from "./progression/balance";
export { EDGE_KINDS, HALF_KINDS, LANE_KINDS, SIDE_LANE_KINDS, SLOT_KINDS, checkSlotRow, isLane, parseSlot, rowSideLanes, slotRowLanes, slotSpelling } from "./roads/slots";
export type { BikeLane, EdgeKind, LaneDirection, LaneKind, RowSideLanes, SideLaneKind, Slot, SlotKind, SlotRowLanes, WidthClass, WidthClassBalance } from "./roads/slots";
export type { BalancePrice, BridgesBalance, KindNumbers, RoadBalance, RoadBridge, RoadBuildBalance, RoadKind, RoadNumbers, RoadType, RoadTypeBalance } from "./roads/balance";
export { AUTO_LEVEL, HIGHWAY_SIDE, ONE_WAY_HIGHWAY_ACROSS, RAMP_ACROSS, RING_GROUND, SAME_LEVEL_HIGHWAYS, isRingType, planRoad, snapToGrid } from "./roads/build";
export { bridgeDeckHeight, bridgeDeckLevel, bridgeRamps } from "./roads/bridge";
export { curveBox, isStraight, minRadius, nearestOnQuad, quadPoint, segmentQuad, subControl, subQuad } from "./roads/curve";
export type { Box, Quad, QuadNearest } from "./roads/curve";
export type { BuildPoint, BuildRoadPayload, PlanStop, RampPlan, RoadPlan, RoadPlanResult } from "./roads/build";
export { gridLines, planRoadGrid } from "./roads/grid";
export { PAIR_SIDES, pairEndNear, pairMinGap, parallelPair } from "./roads/pair";
export type { BuildRoadPairPayload, PairEnd, PairResult, PairRoads } from "./roads/pair";
export type { PairPlan } from "./buildings/bulldoze";
export { CLOVERLEAF_RAMPS, DIAMOND_RAMPS, INTERCHANGE_BALANCE, TRUMPET_RAMPS, draftInterchange, interchangePartWords, nowhereForInterchange, readCrossing, readHighways, readJunction, readPlannedJunction } from "./roads/interchanges";
export { NO_JUNCTION, RING_TYPES, draftRoundabout, roundaboutSite } from "./roads/roundabouts";
export type { RoundaboutDraft, RoundaboutOptions, RoundaboutResult } from "./roads/roundabouts";
export type { CloverleafRamp, DiamondRamp, InterchangeBalance, InterchangeCrossing, InterchangeDraft, InterchangeJunction, InterchangeOptions, InterchangeResult, InterchangeTemplate, TrumpetCross, TrumpetRamp } from "./roads/interchanges";
export type { BuildRoadGridPayload, GridPlan, GridPlanResult, GridProblem, GridStreet } from "./roads/grid";
export {
  SEGMENT_CHANGED,
  SHORT_SECTION,
  UPGRADE_KEEPS_LEVEL,
  WHOLE_ONLY,
  WHOLE_REVERSE,
  planBulldoze,
  planSection,
  planUpgrade,
  sectionable,
  segmentEnds,
  segmentTypeId,
} from "./roads/edit";
export type {
  BulldozePlan,
  BulldozePlanResult,
  BulldozeRoadPayload,
  Section,
  SectionCut,
  SectionPlan,
  SegmentEnds,
  SegmentEndsNetwork,
  SegmentLevelsNetwork,
  UpgradePlan,
  UpgradePlanResult,
  UpgradeRoadPayload,
} from "./roads/edit";
export {
  LEVEL_BORE,
  LEVEL_BRIDGE,
  LEVEL_COUNT,
  LEVEL_ELEVATED_1,
  LEVEL_ELEVATED_2,
  LEVEL_GROUND,
  LEVEL_TUNNEL,
  LEVEL_VIADUCT,
  NETWORK_PATH,
  NETWORK_RAIL,
  NETWORK_ROAD,
  NODE_ALIVE,
  NODE_FIXED,
  NONE,
  SEG_ALIVE,
  SEG_FIXED,
  curveLength,
  isSpanLevel,
} from "./roads/network";
export type { RoadNetwork } from "./roads/network";
export {
  BUILD_LEVELS,
  LEVELS_ALL,
  LEVELS_BORE,
  LEVELS_BRIDGE,
  LEVELS_ELEVATED_1,
  LEVELS_ELEVATED_2,
  LEVELS_GROUND,
  LEVELS_SPAN,
  LEVELS_SURFACE,
  LEVELS_TUNNEL,
  LEVELS_VIADUCT,
  clearanceReason,
  evenGradeHeight,
  heightAlong,
  levelCostMultiplier,
  levelName,
  levelOffset,
  rampLength,
  rampTooShort,
  segmentCostMultiplier,
  segmentShape,
} from "./roads/levels";
export type { LevelledShape } from "./roads/levels";
export { applyRoadDelta, drainRoadChanges, encodeRoadDelta, mergeRoadChanges, recordRoadChanges } from "./roads/delta";
export type { RoadChanges, RoadDelta } from "./roads/delta";
export { CHUNKS_PER_SIDE, CHUNK_SIZE } from "./chunks";
export { UNDO_STEPS, applyUndoDelta, diffUndo, planUndo, tookReason } from "./undo";
export type { UndoDelta, UndoPlanResult, UndoRecord } from "./undo";
export type { NetworkOp, SegmentRow } from "./roads/network";
export { DERIVED_STAGES, prepareDerived, type DerivedStage } from "./derived";
export {
  NETWORKS_ALL,
  NETWORKS_PATH,
  NETWORKS_RAIL,
  NETWORKS_ROAD,
  buildRoadIndex,
  chunkOfNode,
  forSegmentChunks,
  indexNode,
  indexSegment,
  nearestNode,
  nearestPointOnSegment,
  nodeOnNetworks,
  roadIndexOf,
  segmentTouchesBox,
  segmentsInBox,
  unindexNode,
  unindexSegment,
} from "./roads/spatial";
export type { NearestNode, NearestPoint, RoadIndex } from "./roads/spatial";
export {
  NO_EDGE,
  NO_ROUTE,
  ROUTING_BALANCE,
  buildRoutingGraph,
  findRoute,
  findRouteAlong,
  findRouteBetween,
  freeFlowSpeedKmh,
  freeFlowTime,
  routingGraphOf,
  sameRoutingGraph,
} from "./roads/routing";
export type { EdgeCost, PointRoute, PointRouteOptions, Route, RouteEnd, RouteResult, RoutingBalance, RoutingGraph } from "./roads/routing";
export { JUNCTION_MIN_ROADS, buildCongestedGraph, congestedGraphOf, congestedTime, junctionDelaySeconds, junctionOfTypes, junctionTypeOf, mainRoadAt } from "./roads/junctions";
export type { JunctionChoice } from "./roads/junctions";
export type { MainRoad } from "./roads/main-road";
export {
  CONNECTION_BALANCE,
  SIDE_EAST,
  SIDE_NORTH,
  SIDE_SOUTH,
  SIDE_WEST,
  chooseConnectionSites,
  connectionEnd,
  connectionStub,
  mapEdge,
  nearestOutside,
  reachesOutside,
} from "./roads/connections";
export type { ConnectionBalance, ConnectionSite } from "./roads/connections";
export { SCALE_BUILDINGS, SCALE_CITY_RESIDENTS, SCALE_PLAYER, SCALE_SEED, SCALE_SEGMENTS, SCALE_TREASURY, buildScaleCity, createScaleState, generateScaleCity, growScaleCity } from "./scale";
export type { GeneratedScaleCity, ScaleCity, ScaleCityResidents, ScaleCityTotals, ScaleCounts, ScaleTown } from "./scale";
export { SCALE_TAX_RATES, SCALE_TREASURY_PER_RESIDENT, furnishEconomy, placeCityHallNear, type ScaleEconomy } from "./scale-economy";
export { BLOCK_MIN_AREA, blockById, blockIndexOf, blockOnSide, boundsBlocks, buildBlockIndex, listBlocks, sameBlocks } from "./roads/blocks";
export type { Block, BlockIndex } from "./roads/blocks";
