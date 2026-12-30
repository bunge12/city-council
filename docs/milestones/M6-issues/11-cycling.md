# M6-11: Cycling in the split

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 01, 10.

## Goal

Cycling is the fourth mode. Bike lanes make it cheaper, and short trips move from cars to bikes where the lanes are. See "Cycling" in the PRD.

## Scope

- `modes.cycling` in `traffic.json`: speed, the perceived weight, the comfort penalty for each bike lane (none, painted, protected) by the road's speed class, the hill penalty by grade, and the longest ride. All placeholders until issue 21 finds sources
- One search for each origin zone with commutes or shopping, once a job, on the ground roads of kind road and on rings. A cyclist rides both ways on a two-way road and with the traffic on a one-way and a ring. A segment costs its length over the speed, times 1 plus its penalties. The search stops at the longest ride
- No cycling on a highway, a ramp or a tunnel. A bridge is a road, and a ring is ridden as a street with no bike lane
- The split offers cycling to every pair the search reaches
- Each pair's cyclists go on every segment of their route, by direction, for the day as one figure. The landing writes it for each segment and direction
- Bike trips are kept by pair, sparse, in people, for the client's questions and issue 16
- The trips by mode and the statistics series count cycling
- `SNAPSHOT_VERSION` and the protocol version go up, with a migration and a test

## Out of scope

- Off-street paths and cycling to a station, which are M7
- A penalty that reads the day's traffic. M6.md, "Cycling penalties read the road", says why, and this issue's pull request says what it would cost
- The overlay and the cyclists, which are issue 16
- Cyclists slowing cars

## Done when

- [ ] Measured first: the search alone on the 500,000 city, on one thread, and the job's longest path with it, in the pull request before anything is tuned
- [ ] The scenario test: bike lanes on the streets between homes and shops raise the share by bike on those pairs and lower the cars on those streets
- [ ] A test that the same lanes change little for a pair 8 km apart
- [ ] A test that a route takes a street with protected lanes over a shorter avenue with none, and that a steep street costs more than a flat one
- [ ] Cyclists on the segments add up to the bike trips times their routes' segments, exactly
- [ ] The same hash with the worker fast, late and inline
- [ ] Replay fixtures recorded again, and the pull request says which

## Notes

This is the search most likely not to fit. It runs once a job, not once a period, and it can go on a helper worker as a period does. If it does not fit, in order: shorten the longest ride, then take cycling times from a table at the travel zones' 500 m built with the travel table and load no segment, which leaves issue 16 an overlay of trips by zone. Stop for the project owner before the second.

If this grows past one session, land the search and the split first, and the segment figures in a second pull request under the same issue.

The hill penalty uses the segment's rise over its length and nothing rule 6 forbids.
