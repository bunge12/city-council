# M5-13: Assignment

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 11, 12, 24.

## Goal

The trips load onto the roads as flows, each segment gets a volume and a congested time per period, and the result lands in state once a game day on a fixed tick. See "Assignment" in the PRD.

## Scope

- An assignment job kind on issue 11's mechanism. On its start tick, the first of each game day by default, `input` copies the pops, buildings, zones, roads with their capacities, and the congested times in state. `run` makes the trip table with issue 12's `tripsOf` and routes it. The output lands `landAfterTicks` later
- For each period: one search per origin zone on the congested graph from issue 24, started from all its joining nodes with their start times (issue 10), using the congested times in state when the job started. Each pair's cars go on every segment of its route: an all-or-nothing pass
- The pass is blended into the volumes the city has: new volume = old + `blendShare` × (pass − old), with the share in `traffic.json`. Then each segment's time comes from the blended volume with the BPR curve, `t = t0 × (1 + 0.15 × (v/c)^4)`, with `(v/c)^4` as two multiplications and `c` the segment's capacity over the period's hours (M5.md, "How the passes settle")
- A trip inside one zone loads onto the zone's own streets: its cars go on the segments of the zone's joining nodes, shared out by length
- Freight is routed with the cars and its volume is also kept apart per segment, for issue 16
- Segments that changed while the job ran (M5.md, "Roads that change while a job runs"): each segment has a stamp in state, the tick it was last added, split, restyled or removed. `apply` writes a volume and time only to segments whose stamp is older than the job's start tick. A segment made since starts at zero volume and its free-flow time, and gets its first blend from the next job. A segment id reused since the start tick has a newer stamp, so a stale volume never lands on a different road
- State holds, per segment and period, the blended volume, the freight volume, the congested time, and the time the last pass routed on, all in typed arrays. The last of these lets issue 25 give the exact route the pass assigned to any pair. Volumes and times go in the delta exactly as state holds them when a job lands, so the mirror's copy hashes the same as the sim's
- The search breaks ties by id, as M1's does, so a route never depends on the machine or the worker
- The pull request records, on the three scale cities, the job's input size, the time to copy it on the start tick, and its worker time by period
- `SNAPSHOT_VERSION` and the protocol version go up, with a migration that gives an older city zero volumes, free-flow times and stamps of 0, and a test

## Out of scope

- Making it fast on the 500,000 city, which is issue 14. This issue makes it right
- Anything that reads the volumes: demand, tax, land value, the overlay and the cars, which are issues 15 to 19 and 25
- M3's travel table, which stays on free-flow times until issue 15

## Done when

- [ ] Unit tests on a hand-built network: one route, two parallel routes that share the load as the blend settles, and a bottleneck whose time follows the BPR curve
- [ ] A test finds a junction's delay in a route's time, and none at an overpass
- [ ] A scenario test runs a town for ten game days with nothing changing and finds the volumes settle, each day's change smaller than the last
- [ ] A scenario test adds a bypass and finds the old route's volume fall and the bypass's rise over the next game days
- [ ] A test bulldozes a segment and builds a new one on its id between a job's start and land ticks, and finds the new segment at zero volume after the land tick
- [ ] The test from issue 11 runs this job in a worker and inline and finds the bytes equal
- [ ] A replay gives the same state hash. Fixtures with buildings are recorded again for the volumes, with the reason in the pull request

## Notes

A blend share of about a half moves a new bypass to most of its load in two or three game days, which is what exit step 11 needs. A falling share would settle a city that never changes better, but a city always changes. Issue 22 tunes the share.

If this is more than one pull request, split freight's separate volume and the stamps into issues of their own and say so on GitHub.
