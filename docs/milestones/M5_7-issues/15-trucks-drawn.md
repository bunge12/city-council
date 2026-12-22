# M5.7-15: Trucks drawn on freight routes

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 04, 07.

## Goal

Freight is on screen. Trucks run between plants, factories and shops, and they enter and leave the map at the outside connections. See "Trucks" under "M5.7" in the PRD.

## Scope

- A truck stands for a freight trip the way a car stands for a commute. It drives the route the assignment gave its pair of zones, from a building of the kind that ships to one of the kind that takes. The sim does not move it
- An export truck drives to an outside connection and leaves the map at the stub's end. An import truck appears there and drives in
- The count follows the freight volume on the roads in view. Trucks share each preset's cap on drawn cars, so the number of moving vehicles on screen does not grow
- Truck models in the M5.5 look: a box truck and a tractor with a trailer, generated, instanced, with the cars' paint and glass. Low gets the plainer one
- A drawn truck pulls away and brakes more gently than a car, and is as long as it is drawn when the gap rules space it
- Clicking a truck opens a card: what it carries, raw materials or goods, where from and where to, with an outside connection named as the map edge. It stands for no pop, and the card has no home and no follow-to-work. Following it to its destination works as for a car
- Which building a truck leaves and reaches is picked in the zone by a hash of the pair and the tick, as pops are found, never the sim's generator
- The traffic sound layer counts a truck as a vehicle. No new sound

## Out of scope

- Trucks the sim tracks
- Loading and unloading at a dock
- The trip back empty
- Trailers parked at buildings, which is issue 16

## Done when

- [ ] Unit tests: the share of drawn vehicles that are trucks follows the freight share of the roads in view, and the cap holds
- [ ] A unit test for a truck's path at a connection: it starts or ends at the stub's end, and is taken off there
- [ ] A Playwright test on a town with no industry finds trucks on the stub driving in, clicks one and reads its card
- [ ] A Playwright test on a town that exports finds trucks driving out
- [ ] Frame time in the street band at Balanced on the 500,000 city, and draw calls and triangles against `frame-budgets.json`, in the pull request
- [ ] The look lab's road scenes are drawn again where a truck is now in them
- [ ] Browser evidence of trucks on an industrial street and at a connection at each preset, published as an artifact and linked on the pull request

## Notes

Industrial buildings hold few jobs for their ground. A street of ten large factories has less than one truck on it at a time, drawn to scale. Do not raise the count to make a district look busy. Issue 16 does that with what stands still.

A look lab scene must not depend on which vehicle a hash picks. Fix the scene's clock and tick as the other scenes do.
