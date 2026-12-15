# M5.6-02: A road type's numbers from its slots

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 01.

## Goal

The sim reads everything it needs about a road type from its slots and its class, so a type a player builds works exactly as a built-in one does. See "What the sim reads from a road type" under "M5.6" in the PRD.

## Scope

- One function in the sim, exported from its entry file, that turns a class and a row of slots into the numbers a road type holds: lanes each way, one-way or not, speed, capacity a lane, grade, curve radius, whether it can be zoned, junction rule, and price, upkeep, demolition and bridge price a metre
- Three kinds: road, highway and highway ramp. A type's kind is read from its lane slots (issue 01): lanes, highway lanes or highway ramp lanes. Nobody picks it. `roads.json` gets a table by kind and class holding the numbers each built-in type holds today: speed, capacity a lane, grade and curve radius. The highway kinds stay locked by `highways`, in `progression.json` as now. A road of the small class is the street, of the medium and large classes the avenue. A highway is the highway in every class. A highway ramp exists in the small class only
- Lanes each way come from the lane slots. A type whose lanes all run one way is a one-way
- Price and upkeep a metre are the sum of the slots' prices, kept in `roads.json` per slot kind, each with a source year or a placeholder flag. Each lane kind has its own price. $700 a metre for a lane and $3,000 for a highway lane or a highway ramp lane are today's prices by the lane, so the built-in types keep their prices if every other slot is free. The road lane carries the street's and avenue's 2023 source year and the highway lane the highway's 2026, since `escalation` raises each from its own year. Sidewalk, shoulder, median, parking and verge get a sourced price or a placeholder. A 1.5 m half has its own whole-dollar price in the file, not half of the 3 m one
- Demolition and bridges are priced by width, as now, so they come from the class and not the slots. Demolition stays $30 a square metre over the class width. A bridge stays the deck price over a deck 2 m wider than the road, which today is folded into a multiplier per type. Both formulas go in `roads.json` and serve custom types too
- The junction rule, as M5_6.md proposes. Today a junction has signals if any road at it is a signals type, yield signs only if every road is a priority type, and is a merge if every road is a merge type. That logic stays, and the rule says which sets a type is in: a highway is a merge type only. A highway ramp is a merge type and a priority type, so it still yields where it lands on a street. A small road with three or more lanes, and every medium and large road, is a signals type. A small road with fewer lanes is a priority type. Trips start on roads, never on a highway or a ramp. `traffic.json`'s `signalTypes`, `priorityTypes`, `mergeTypes` and `joinRoadTypes` are replaced by the rule, or kept and proven equal to it, whichever leaves less to go wrong
- The five built-in types are then nothing but a name, a class and a row. The per-type numbers go from `roads.json`
- Zoning needs a sidewalk. A side of a road can be zoned when the road's kind is road and the outermost slot on that side is a sidewalk, 3 m or 1.5 m. A road with a sidewalk on one side is zoned on that side only. A highway and a ramp are never zoned, whatever their slots. Every built-in road has a sidewalk on both sides, so none of them changes

## Out of scope

- Custom types in state, which is issue 06
- Any change to a built-in type's speed, capacity, grade or radius
- Lane-level traffic. Capacity stays lanes times capacity a lane

## Done when

- [ ] A test derives each built-in type and finds its lanes, direction, speed, capacity, grade, radius, zoning and junction rule exactly as before this issue
- [ ] A test holds each built-in type's price and upkeep within a tenth of the figures before this issue. Demolition and bridge prices follow the new widths by their formulas: a street's demolition is up a fifth, a one-way's and a ramp's up a half, a highway's down a fifth. The pull request lists every figure before and after
- [ ] Tests for rows no built-in has: one lane each way on 18 m, three lanes one way on 12 m, a highway on 18 m, lanes with parking either side
- [ ] Tests for zoning: cells on both sides of a road with two sidewalks, on one side only of a road with a sidewalk on one side and a shoulder on the other, on neither side of a road with verges outermost, and none along a highway that has a sidewalk slot. The grower, the zone tool and `BuildRoadGrid` all hold with a road zoned on one side
- [ ] Tests give the junction type for each mix of kinds and lane counts at a node
- [ ] A test refuses a highway ramp outside the small class, and a row that mixes lane kinds
- [ ] Replay fixtures move only with the balance stamp, or the pull request says which moved and why
- [ ] `pnpm balance` on the standard cities before and after, in the pull request

## Notes

If a sourced sidewalk or shoulder price pushes a built-in type past a tenth of today's, lower the lane's share so the total holds. The prices players have learned matter more here than which slot carries them.

The highway's median slot is new ground the old highway did not price. Its 24 m is also 6 m less to demolish and to deck on a bridge.
