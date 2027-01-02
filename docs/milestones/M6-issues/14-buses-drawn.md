# M6-14: Buses drawn on their lines

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 05, 08.

## Goal

Each bus a line runs is drawn driving its path and stopping at its stops.

## Scope

- A bus model in the theme pack, generated in code, about 12 m long, tinted with its line's colour on a band
- For each running line in view the client draws as many buses as the line has, spaced evenly round its path by the motion clock. Each moves at the congested speed of the segment it is on, as cars do, and stands at each stop for the dwell
- Buses keep to the bus lane where the road has one and to the kerb lane otherwise
- A click on a bus opens a card with its line, the stop it is heading for, and the riders aboard, which is the load of the hop it is on shared between the line's buses. The card can follow the bus
- In the district band a bus is a short bar in its line's colour. In the city band none is drawn. Changed in #1144: the bars show only with the transit overlay on or the Lines panel open, and otherwise a bus is drawn as high up as the cars are
- A cap on buses drawn at each preset in the client's config
- A line whose path has a segment stamped since the landing draws its buses only on the part before it

## Out of scope

- Riders getting on and off, which is issue 18
- Sound, which is issue 20
- Buses in queues. A bus on a jammed road moves at the road's speed and takes no place in the drawn queue

## Done when

- [ ] Unit tests: buses are spaced evenly, a bus stands at a stop for the dwell, and a loop's buses go round one way
- [ ] An e2e test on a held clock counts a line's buses in view and clicks one
- [ ] Draw calls and triangles in the street band on the scale town with its network, at each preset, inside the frame budgets
- [ ] Browser evidence: a short recording of a line at street zoom and pictures at each preset, on an artifact linked from the pull request

## Notes

The buses are the client's, as the cars are. Nothing here is state, and two players in one city need not see a bus at the same spot.
