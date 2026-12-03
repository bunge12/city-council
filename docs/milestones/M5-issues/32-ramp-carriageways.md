# M5-32: Traffic keeps to its carriageway where a ramp joins a highway

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 26. GitHub: #580.

## What's wrong now

A highway is one two-way segment. Where a highway ramp joins it, the routing graph has a single node and no carriageways. A car coming off an on-ramp can take the highway either way, cutting across three lanes and the median to head the other direction. An on-ramp and an off-ramp that end at the same node let a car turn from one straight onto the other. The cars on screen follow these routes, so players see cars come up an on-ramp and turn left against the arrows. M5-26 left this open in the PRD under "Crossing through a ramp node".

## Scope

- A node whose road segments are one or two highways plus at least one highway ramp, and nothing else, becomes two nodes in every search, one per carriageway. A way leaves the node only from the carriageway its segment leaves.
- A ramp goes with the carriageway its arrows point along. A ramp nearly square to the highway goes with the carriageway on its side. Traffic keeps right, as the cars on screen already do.
- M1's pathfinder, which drives the route tool and a car's legs to and from its building, uses the rule. So do M3's travel table and the assignment.
- The split is derived data. State, snapshots and the protocol don't change.

## Out of scope

- Letting the player choose how each lane connects. That is lane-level traffic, which the project does not do.
- Turn delays at junctions.

## Done when

- [ ] A test shows an on-ramp's traffic leaves only the way it points
- [ ] A test shows no car turns from an on-ramp onto an off-ramp at the same node
- [ ] A test shows a square ramp goes with the carriageway on its side
- [ ] A test shows the travel table matches the pathfinder through a merge
- [ ] The PRD's "Crossing through a ramp node" is replaced by the new rule
