# M5-25: Asking the sim about assigned trips

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 13.

## Goal

The client can ask which routes the last assignment gave and who is on them, so the overlay can say where a road's traffic goes and a car on screen can stand for a real pop on its real route. Rule 8 in CLAUDE.md: cars are drawn from routes the sim has already assigned.

## Scope

- `assignedRoute(state, origin, destination, period)`, exported from the sim entry: the route the last pass gave that pair of zones, from the times it routed on (issue 13 keeps them in state) and the same search, coarse graph included once issue 14 adds it. It runs on the mirror, which holds those times, so the client can route a car itself
- The client has no pop rows: since M3-05 a delta carries only each building's people and jobs filled, and the mirror's pop table is not to be read (`pops/delta.ts`). So two queries go to the sim worker, answered from state between steps and never changing it:
  - `segmentTrips(segment, period)`: the zone pairs whose assigned route crosses the segment, with their cars, worked out by routing every pair with trips again on the times the last pass used. It costs about one pass of searches, so the pull request records its time on the 500,000 city. It describes the last pass, not the blended volume the overlay shows, and the overlay's panel says so (M5.md, "Where the traffic on a segment comes from")
  - `tripPops(origin, destination, period, count)`: up to `count` pops whose trip is on that pair in that period, weighted by their cars, with each pop's size, home building and workplace or shop. Picked by a hash of the pop id and the tick, not the sim's generator, so asking never moves state
- Both are protocol messages, so the protocol version goes up. State does not change shape
- The PRD's M5 section says "the sim already knows each pop's home, workplace, mode and assigned route". Change it to say how this issue does it: pairs of zones have routes, and a pop is found on request

## Out of scope

- Drawing anything, which are issues 18 and 19

## Done when

- [ ] A test finds `assignedRoute` equal, segment by segment, to the route the last pass loaded for that pair, on the mirror and in the sim
- [ ] A test finds `segmentTrips`' cars for a segment equal to that segment's volume from the last pass
- [ ] A test finds `tripPops` give pops whose home and workplace are in the pair's zones, and the state hash unchanged by asking
- [ ] Both queries' times on the three scale cities in the pull request
- [ ] A replay gives the same state hash
