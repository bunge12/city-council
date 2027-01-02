import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BALANCE_STAMP, createState, hashState, replay, replaysUnderThisBalance } from "../src/index";
import { BALANCE_FILES, balanceStampOf } from "../src/balance-stamp";

// The balance stamp (M1 review, issue 80): a city says which balance numbers
// it was made under, so a log is not replayed under others without notice.

describe("the balance stamp", () => {
  const files = {
    roads: {
      _about: "Words for people.",
      types: [{ id: "street", maxSlope: 0.16, buildCostPerMetre: { amount: 900, sourceYear: 2024, source: "A report", note: "Rounded." } }],
    },
    time: { ticksPerDay: 100 },
  };

  const copy = (): typeof files => JSON.parse(JSON.stringify(files)) as typeof files;

  it("changes when a number changes", () => {
    const steeper = copy();
    (steeper.roads.types[0] as { maxSlope: number }).maxSlope = 0.12;
    expect(balanceStampOf(steeper)).not.toBe(balanceStampOf(files));
    const dearer = copy();
    (dearer.roads.types[0] as { buildCostPerMetre: { amount: number } }).buildCostPerMetre.amount = 901;
    expect(balanceStampOf(dearer)).not.toBe(balanceStampOf(files));
  });

  it("does not change when only the words for people do, or the order of the keys", () => {
    const reworded = copy();
    reworded.roads._about = "Other words.";
    const price = (reworded.roads.types[0] as { buildCostPerMetre: Record<string, unknown> }).buildCostPerMetre;
    price["source"] = "Another report";
    price["note"] = "Not rounded.";
    price["sourceUrl"] = "https://example.com";
    expect(balanceStampOf(reworded)).toBe(balanceStampOf(files));
    expect(balanceStampOf({ time: files.time, roads: files.roads })).toBe(balanceStampOf(files));
  });

  it("covers every balance file the sim reads, and is pinned", () => {
    // budgets.json is CI's timing budgets, not the game's numbers, so it is not in the stamp.
    const dir = join(dirname(fileURLToPath(import.meta.url)), "../balance");
    const files = readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "budgets.json").map((f) => f.replace(/\.json$/, ""));
    expect(Object.keys(BALANCE_FILES).sort()).toEqual(files.sort());
    expect(BALANCE_STAMP).toBe(balanceStampOf(BALANCE_FILES));
    // Moves with any balance number. Update it with the replay fixtures and say which number moved.
    // #376 moved it: economy.json joined the stamp, on top of #358's cell settle weights in zoning.json.
    // #379 moved it again: roads.json's upkeep became a yearly share of build cost.
    // #381 moved it again: economy.json gained the sales and output per job business tax is charged on.
    // #420 moved it again: demand.json's notes on the bars' waiting parts.
    // #383 moved it again: economy.json gained the mixed development charge and how a charge slows the grower.
    // #384 moved it again: economy.json gained the cap on expropriation records.
    // #382 moved it again: demand.json gained a tax weight on each bar, and pops.json the tax weight on satisfaction by wealth.
    // #385 moved it again: pops.json gained the satisfaction hit from displacement.
    // #387 moved it again: progression.json, the population milestones, joined the stamp.
    // #386 moved it again: economy.json gained the larger credit limit's multiple, and progression.json the milestone that opens it.
    // #426 moved it again: demand.json gained residentsPerUnfilledHome.
    // #388 moved it again: economy.json gained the landmarks, and progression.json the milestones City Hall grows at.
    // #442 moved it again: demand.json gained buildingsPerDayPer100kResidents, so workplace growth scales with the city.
    // #394 moved it again: economy.json priced the other city spending and tuned the tax rates, and roads.json the upkeep shares.
    // #465 moved it again: roads.json gained plan mode's limits.
    // #475 moved it again: jobs.json, the background jobs' land ticks, joined the stamp.
    // #496 moved it again: zoning.json's maxRectsPerCommand went from 64 to 32.
    // #474 moved it again: traffic.json, the traffic numbers, joined the stamp, and roads.json gained a source for each capacity.
    // #476 moved it again: traffic.json gained peoplePerHousehold and freightOutsideShare for the trips.
    // #470 moved it again: roads.json priced elevated roads and tunnels and made the highway buildable, and progression.json gained the highway unlock.
    // #488 moved it again: traffic.json gained the junction types and their delays.
    // #523 moved it again: roads.json gave the highway the avenue's maxSlope and minCurveRadius.
        // #477 moved it again: traffic.json gained the assignment switch and route step, and a blend share of a half.
    // #527 moved it again: roads.json gained the highway ramp, and traffic.json put it in the merge and priority lists.
    // #478 moved it again: traffic.json turned the assignment on, moved its land tick to 99 and gained the long-trip groups.
    // #480 moved it again: economy.json gained the freight delay threshold, and demand.json the freight delay weights.
    // #479 moved it again: demand.json gained the residential commute weight and the commute's neutral figure and scale, and pops.json the commute and street congestion losses.
    // #481 moved it again: landvalue.json gained congestion, road noise by road type and level, and maxNoise.
    // #592 moved it again: traffic.json gained landTicks, the ticks an assignment lands over.
    // #569 moved it again: traffic.json gained the assignment schedule, the periods each game day routes.
    // #486 moved it again: demand.json's commute neutral figure went from 300 to 600 seconds and its scale from 600 to 1,200.
    // #646 moved it again: buildings.json's bulldozeMaxBuildings went from 1,000 to 500.
    // #812 moved it again: roads.json gained the width classes and each type's class and row of slots.
    // #812 moved it again: each type's width now comes from its class, so `width` left roads.json.
    // #813 moved it again: a road type's numbers now come from its slots, roads.json gained kinds, slot prices and width-priced demolition and bridges, and traffic.json lost its lists of road types.
    // #817 moved it again: roads.json gained the custom type numbers (base, most and name length).
    // #823 moved it again: interchanges.json, the interchange generator's lengths, joined the stamp.
    // #823's second part moved it again: the trumpet's lengths in interchanges.json.
    // #827 moved it again: interchanges.json gained the roundabout's smallest and largest radius.
    // #826 moved it again: interchanges.json gained the cloverleaf's loop radius, legs and outer ramps' range.
    // #826's second part moved it again: the directional T's sweeping ramps.
    // #825's third part moved it again: how far the trumpet looks for a pair's far carriageway.
    // #930 moved it again: the tightest curve a T's through highway may take under its ramps.
    // #968 moved it again: looser fit limits, with joints rounded off and how deep ramps may lie inside a curve.
    // #947 moved it again: what each building type makes and takes, the materials plants and their share.
    // #967 moved it again: roads.json's levels gained Auto's tunnel depth and bridge height, and levelCosts a land bridge's price.
    // #948 moved it again: the chain's rates a job in traffic.json.
    // #951 moved it again: commute shares of their own for factory and plant jobs, their shifts.
    // #948's second half moved it again: the grower's margin between plants and factories in buildings.json replaced their share.
    // #949 moved it again: traffic.json lost freight's outside share and a factory's freight rate, which the daily balance's flows replace.
    // #956 moved it again: economy.json gained the import cuts, and demand.json's industrial bar traded `goodsNeeded` and `factoryJobsPerShopJob` for `imports`.
    // #950 moved it again: traffic.json's cars a truck takes on the road.
    // #952 moved it again: traffic.json's blend hold and floor, the share of a pass blended in once a period's figures age.
    // #953 moved it again: traffic.json's curve of a junction's delay by the load entering it.
    // #954 moved it again: traffic.json's spill-back, the delay a road over capacity hands back onto the roads that feed it.
    // #955 moved it again: traffic.json's turn factors, what a left, a right and straight on cost at each kind of junction.
    // #1031 moved it again: traffic.json's load curve became one for each kind of junction, with yield signs' own.
    // #1055 moved it again: roads.json gained the bus and bike lanes' prices and the three types with them.
    // #1057 moved it again: economy.json's bus stops, their price, upkeep, reach, spacing and cap.
    // #1058 moved it again: economy.json's bus lines, a bus's price and the lines' caps.
    // #1098 moved it again: traffic.json's delay, curve, turn factors and load for a junction with a main road.
    // #1062 moved it again: traffic.json's bus, its dwell at a stop, its riders, how near a changed road re-routes a line and the longest hop a line's path is looked for.
    // #1063 moved it again: traffic.json's bus, how far a rider walks to a stop and between stops, how many times they change and the fare.
    // #1064 moved it again: traffic.json's bus, the curve of a full line's extra wait by its crowding.
    // #1079 moved it again: economy.json gained the bus stations and the kerb stop's cap on lines, and traffic.json a station's reach.
    // #1066 moved it again: economy.json's fare and a bus's running cost a day, and traffic.json's bus lost its fixed fare.
    // #1065 moved it again: traffic.json's bike, its speed, weight, ends, comfort and hill penalties and the longest ride.
    // #1080 moved it again: economy.json's large bus station stands on a 7 by 5 lot, not 6 by 6, so its twelve bays fit.
    // #1067 moved it again: landvalue.json gained the points for a served bus stop nearby.
    expect(BALANCE_STAMP).toBe("523a6e274752bd33");
  });

  it("is on every new city and every replayed one, and is part of the state hash", () => {
    const state = createState(5);
    expect(state.balance).toBe(BALANCE_STAMP);
    expect(BALANCE_STAMP).toMatch(/^[0-9a-f]{16}$/);
    expect(replaysUnderThisBalance(state)).toBe(true);
    expect(replay(5, [], 3).balance).toBe(BALANCE_STAMP);
    expect(hashState({ ...state, balance: "" })).not.toBe(hashState(state));
    expect(replaysUnderThisBalance({ balance: "" })).toBe(false);
  });
});
