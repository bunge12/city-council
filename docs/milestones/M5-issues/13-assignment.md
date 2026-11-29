# M5-13: Assignment

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 11, 12.

## Goal

The trips load onto the roads as flows, each segment gets a volume and a congested time per period, and the result lands in state once a game day on a fixed tick. See "Assignment" in the PRD.

## Scope

- An assignment job kind on issue 11's mechanism. Its input is the trip table from issue 12, the routing graph and each segment's capacity, and the volumes the city already has. It starts on the first tick of each game day and lands `landAfterTicks` later
- For each period: route every origin zone to its destinations on the routing graph with the current congested times, add each pair's cars to every segment on its route, then work out each segment's time with the BPR curve, `t = t0 × (1 + 0.15 × (v/c)^4)`, with `(v/c)^4` as two multiplications and `c` the segment's capacity over the period's hours
- One all-or-nothing pass per job and period, blended into the volumes the city has by the method of successive averages, so volumes settle over game days and each job costs one pass (M5.md, "How the passes settle"). A road change restarts the blend for the segments it adds or removes
- A trip inside one zone loads onto the zone's own streets: its cars go on the segments of the zone's joining nodes, shared out by length
- Junctions: the sim derives each junction's type from the rule the client draws with since #87, signals where an avenue meets others and priority elsewhere, and the edge cost function adds its delay from `traffic.json` on entering the junction. A crossing between levels has none (M5.md, "Junction types and their delay")
- The routing graph's edge cost becomes the congested time of the period chosen for routing, the morning peak by default, as M1 planned. `findRoute` and `findRouteBetween` stay as they are
- State holds, per segment and period, the volume and the congested time, in typed arrays. They go in the delta once a job lands, compressed to what the overlay and the cars need
- The search breaks ties by id, as M1's does, so a route never depends on the machine or the worker
- `SNAPSHOT_VERSION` and the protocol version go up, with a migration that gives an older city zero volumes and free-flow times, and a test

## Out of scope

- Making it fast on the 500,000 city, which is issue 14. This issue makes it right
- Anything that reads the volumes: demand, tax, land value, the overlay and the cars, which are issues 15 to 19

## Done when

- [ ] Unit tests on a hand-built network: one route, two parallel routes that share the load as their times converge, and a bottleneck whose time follows the BPR curve
- [ ] A test finds a junction's delay in the route's time, and none at an overpass
- [ ] A scenario test runs a town for ten game days and finds the volumes settle, each day's change smaller than the last
- [ ] A scenario test adds a bypass and finds the old route's volume fall over the next game days
- [ ] The test from issue 11 runs this job in a worker and inline and finds the bytes equal
- [ ] The job's worker time on the three scale cities in the pull request, with no budget held yet
- [ ] A replay gives the same state hash. Every fixture with buildings is recorded again for the junction delays and the volumes, with the reason in the pull request

## Notes

Junction delays change free-flow times, so M3's travel table and job matching move with them. Run `pnpm balance` before and after and put both in the pull request.

Do not move M3's travel table to the congested times here. That is issue 15.
