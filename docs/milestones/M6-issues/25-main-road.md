# M6-25: Road signs, with a main road the others yield to

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: M5.7.

## Goal

The player can give one road the way at a junction. Its traffic drives through without a stop and gets no sign. Every other road there gets a yield sign and waits. Artur asked for it on 30 December 2026, together with a new name for the tool, Road signs instead of Traffic lights.

It isn't a bus issue. It follows M5.7-20, the switch between lights and yield signs, and sits here because M5.7 is closed.

## Scope

- `SetJunction` takes a third type, `mainRoad`, and with it the two segments the main road runs along. It is free and undo takes it back
- The main road runs along two roads. At a T one road yields, at a crossing two, and where five roads meet three. It may turn a corner
- The sim offers the bigger road first, then a pair that runs straight on, then the busier one. The player can pick any other pair traffic can drive through
- The choice is kept as two directions, so it holds when a road there is upgraded or split. If one of the two roads goes, the main road is the first pair the sim would offer with no traffic counted, until a road leaves that way again
- The wait on the yielding roads grows with the main road's cars an hour, however wide it is, and with their own. A left off the main road costs a little, since it crosses the oncoming side
- Everything that reads a junction's delay follows it: the assignment job, the turn costs, the travel table, bus hop times, the drawn signs and how the drawn cars take turns
- The tool shows all three choices with what each costs there, and marks the main road on the map

## Out of scope

- Stop signs, and lights on one road only
- A main road as the default at any junction. Cities keep the lights and signs they have
- Setting a whole avenue's junctions in one go

## Done when

- [x] Sim tests: the command, its refusals, undo, save and load, and a replay with the same hash
- [x] A sim test: each of the three choices is the cheapest at some junction
- [x] A sim test: traffic moves to a road that is given the way, and off one that must yield to a busy road
- [x] A save from the version before opens with every junction as it was
- [x] Only the yielding roads have signs on the map, and the drawn cars on the main road drive through without waiting their turn
- [x] A Playwright walkthrough of the tool, with pictures

## Notes

The numbers come from the Highway Capacity Manual's two-way stop formula and are placeholders for M6-21 to tune.
