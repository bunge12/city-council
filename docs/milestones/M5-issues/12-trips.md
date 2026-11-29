# M5-12: Trips: commutes, shopping and freight

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 10.

## Goal

The city's pops and buildings give a table of car trips between traffic zones for each period. See "M5 Traffic" and "Traffic zones" in the PRD.

## Scope

- `tripsOf(copy)` is a pure function of the arrays the assignment job copies out of state (pops, buildings, zones and roads), so it runs in the job's worker, never in the step. It gives a sparse trip table per period: for each pair of traffic zones with trips between them, the cars in that period, in fixed-point whole numbers so every host adds them up the same
- Commutes: each pop with a job sends its workers from its home's zone to its workplace's zone in the morning peak and back in the evening peak, at the shares and the people per car in `traffic.json`
- Shopping: each household sends its daily trips to commercial and mixed buildings by its wealth's rate. They split over the shop zones within the longest shopping drive in `traffic.json`, by their shop jobs and a weight that falls with free-flow travel time, the curve job matching uses, keeping only each origin's nearest destinations up to the count in `traffic.json`. Without the cut-offs every pair of zones would get a share and the table would not be sparse. The split is the expected share, with no draw from the generator, so the table is the same on every run. The periods share the trips out
- Freight: each factory sends its daily trips to commercial and mixed buildings, split as shopping is with its own cut-offs, and to the outside connections, split between them by travel time. Offices send almost none. Freight stays a class of its own through the table, so issue 16 can read its delay and M9's truck ban can route it apart
- Trips with no route, from a zone with no road or between pieces of road that do not join, are counted and dropped, and the count goes in the job's output for the debug panel
- A trip inside one zone goes in the table on the zone's own row, and issue 13 loads it onto the local streets

## Out of scope

- Routing the trips, which is issue 13
- Mode choice. Every trip drives until M6
- Trips that landmarks draw, beyond their own jobs

## Done when

- [ ] Unit tests on a small city count commutes, shopping and freight trips per period and find each equal to the rates in `traffic.json` times the pops and jobs
- [ ] A test finds the morning peak's commutes the evening peak's reversed
- [ ] A test finds trips from a zone with no road dropped and counted
- [ ] A test finds `tripsOf` give the same bytes on two runs and after a save and load
- [ ] `tripsOf` on the 500,000 city: its time, the number of zone pairs with trips by kind, and the table's size, in the pull request
- [ ] No change to the shape of state

## Notes

A sparse table keyed by origin, with each row's destinations sorted, keeps the sum order fixed and suits issue 13, which routes one origin at a time.

The shopping and freight splits read free-flow times until issue 15 gives congested ones. Say in the pull request which table they read.
