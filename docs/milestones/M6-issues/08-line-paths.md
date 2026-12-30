# M6-08: A line's path and its wait

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 01, 04, 07.

## Goal

Each running line has a path on the roads, a ride time between each pair of stops and a wait between buses, all found in the assignment job.

## Scope

- The job's input copies the stops, the roads they serve and the lines
- For each running line the job routes from each stop to the next on the congested graph's roads at free-flow time, then back for an out and back line. A stop is entered in a direction its road allows, so a stop on a one-way is reached by driving round to it. A path may run through a ring. A hop with no route marks the line as broken from that stop, and the line runs on the stops before it
- A hop's ride time in each period is the sum of its segments' times in that period, from the figures the job copied, with the junction delays. Where the direction driven has a bus lane the segment costs its free-flow time. A dwell at each stop is added from `traffic.json`
- The wait is the round trip time in the morning peak over the line's buses, in whole seconds
- The landing writes each line's path, its hop times by period and its wait into state, with the traffic figures, in the landing's last part
- A line that lost a stop, to the bulldozer or with its road, is routed between the stops it has left by the next job. That is the re-route
- A line made or changed since the job started keeps what it had, or nothing, until the next landing. Its figures carry the job's start tick, as a segment's stamp does
- `modes.bus` in `traffic.json`: the dwell and the capacity of a bus, placeholders with a source to find
- Deltas carry the paths and times when they land. The protocol version goes up
- `SNAPSHOT_VERSION` goes up, with a migration and a test

## Out of scope

- Riders, which are issue 09
- Buses adding to a road's volume
- A different wait in each period

## Done when

- [ ] Unit tests: a line along one avenue has the avenue's segments as its path both ways, a loop comes back to its first stop, a line whose road is bulldozed between two stops drives another way after the next landing, and one with no other way is broken at the right stop
- [ ] A test that a stop on a one-way is served in both legs by a path that drives round
- [ ] A test that a bus on a jammed avenue is as slow as the cars, and on the same avenue with bus lanes it rides at free flow
- [ ] A test that doubling the buses halves the wait
- [ ] The same hash with the worker fast, late and inline
- [ ] The job's time on the 500,000 city with 64 lines of 32 stops, in the pull request
- [ ] The line panel shows the wait. Its e2e test reads it after a landing

## Notes

The route between two stops is short, so a search bounded by a few kilometres is enough. If 64 lines cost more than a few milliseconds, route only the lines whose stops or whose path's segments were stamped since the last job and carry the rest over from the copy.

Free-flow routes keep a line's path still from day to day. A path that followed congestion would move the buses off the avenue the player drew them on.
