# M5.7-01: A car's path does not double back

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: M5.6.

## Goal

A drawn car stops driving away from its lot, turning round and coming back past it. See "Traffic fixes in the client" under "M5.7" in the PRD.

## Scope

- Reproduce it first, in a unit test on a small network: a car whose lot lies along its pair's route drives to the traffic zone's join and straight back. The PRD's cause was found by reading the code, so the test comes before the fix
- A car's path is three pieces joined end to end in `traffic-cars.ts`: the streets from its lot to the first node of its pair's route, the route, and the streets from the route's last node to the destination lot. Where two neighbouring pieces cover the same stretch of road in opposite directions, the loop is cut out, and the car joins the route where the loop began
- The same at the destination end of the trip
- A car that has to turn round still does: at a dead end, or where a one-way lets it reach its lot no other way
- The car's card and the followed route show the path the car drives, not the uncut one
- The trip's time on the card stays the sim's figure for the pair. Only the drawn path changes

## Out of scope

- Where a zone joins the road graph, which is the sim's and moves every traffic figure
- Queues, which are issue 04, and trucks, which are issue 15

## Done when

- [ ] The unit test that reproduces the loop fails before the change and passes after it
- [ ] Unit tests: a lot along the route at the origin, the same at the destination, both at once, a dead end that still turns round, a one-way that still goes round the block
- [ ] A Playwright step follows a car from a lot that lies along its route and finds no stretch of its path driven twice in opposite directions
- [ ] The M5 walkthrough's car steps pass
- [ ] Browser evidence of the same car's path before and after, published as an artifact and linked on the pull request

## Notes

The sim assigns no route to a lot, only to a pair of zones, so the two end pieces are the client's own. Nothing in the sim changes and no fixture moves.
