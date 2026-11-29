# M5-24: Junction types and their delay

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 10.

## Goal

The sim knows what kind of junction each node is, and the time a junction costs, so the assignment can make junction design matter without simulating lanes. See "Assignment" under M5 in the PRD: "Intersections add a fixed delay by type."

## Scope

- The rule for a junction's type moves from the client into the sim, as rule 1 and rule 10 need. Today `ROADS.props.signalTypes` and `yieldTypes` in `packages/client/src/render/config.ts` decide it at draw time (`road-geometry.ts`): a junction of three or more roads on the ground gets lights when an avenue is among them, yield signs when every road is a street or a one-way, and nothing otherwise. The two lists go into `traffic.json`, the sim exports `junctionTypeOf(net, node)`, and the client draws from it, so the lights on screen and the delay in the sim never disagree
- Junction types: signals, priority (yield signs), merge (three or more highway segments at a node), and none. A node joining two roads, a curve joint, a grid's split or a ramp's end where it meets one road, has no junction and no delay. A crossing between levels has no node and so no delay
- Delays in seconds by type in `traffic.json`, each with a source, for example the Highway Capacity Manual's average control delay at signals and at two-way stop control, or a placeholder flag
- A congested routing graph, separate from M1's free-flow `routingGraphOf`, which M3's travel table, `nearestOutside` and the route tool go on reading unchanged. Its edge cost is the segment's time plus the delay of the junction the edge enters. A junction's type depends on the other segments at its node, so adding or removing a segment refreshes every edge into its two nodes, and `sameRoutingGraph` holds a kept graph equal to one built afresh
- The congested graph is derived data, never saved, built from state: free-flow times until issue 13 puts congested times in state

## Out of scope

- Roundabouts, which have no tool in v1
- Turn costs by direction. One delay per junction type, whatever the turn

## Done when

- [ ] Unit tests give each junction type on hand-built nodes, including a two-road node with none and a highway merge
- [ ] A test finds the client's lights and signs at the same nodes as before the move, on the scale city, and the road screenshots unchanged
- [ ] A test adds and removes a segment at a junction and finds the congested graph equal to one built afresh
- [ ] A test finds a route's time on the congested graph equal to the free-flow time plus the delays of the junctions it passes
- [ ] No change to the shape of state. M3's travel table and job matching do not move, so replay fixtures move only with the balance stamp

## Notes

Keeping M3's table on the free-flow graph here means this issue moves no figure in `pnpm balance`. The junction delays reach job matching in issue 15, with the congested times.
