# M5.7-08: A truck counts as two cars

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 07.

## Goal

A freight trip takes two cars' worth of a road's capacity. A road full of trucks fills sooner and everything on it slows together. See "Trucks" under "M5.7" in the PRD.

## Scope

- A figure in `traffic.json`, cars for each truck, with its source year. Two is the usual figure for level ground. Find the source, the Highway Capacity Manual's passenger car equivalent for heavy vehicles, or mark it a placeholder
- Assignment loads each freight trip onto its route at that many cars. The volume in state is in cars' worth, and the congested time and the overlay's ratio follow from it
- The freight figure in state keeps counting trucks
- The client turns a road's volume into the vehicles it draws. It now counts vehicles: the volume less the extra car's worth of each truck, so a truck does not show as two cars
- A truck is no slower than the cars round it: one time for each direction of a segment, as now
- The segment readout and the traffic panel say trucks and cars apart, with the cars' worth beside the trucks
- Road noise and land value's congestion read the volume, so they count a truck as two. Say so in the PRD
- A save from before keeps its volumes until the next landing. No snapshot bump

## Out of scope

- Slower trucks, grades that slow them, and truck bans, which is M9
- How drawn trucks pull away and brake, which is issue 15

## Done when

- [ ] A sim test: a road whose traffic is all trucks reaches capacity at half the trips a road of cars does
- [ ] A test that the freight figure still counts trucks, and the volume cars' worth
- [ ] A client test: a road of trucks draws as many vehicles as it did before this issue
- [ ] `segmentTrips` gives each pair's cars and trucks as before, with the cars' worth it loads
- [ ] `pnpm balance` on the standard cities against the run before, for the share of road over capacity and freight delay, in the pull request
- [ ] Replay fixtures with traffic are recorded again, and the pull request says which
- [ ] Browser evidence of the readout on a freight road, published as an artifact and linked on the pull request

## Notes

The alternative keeps noise and land value on vehicles and applies the two only to capacity. It needs a second volume for each direction, period and segment in state. The spec proposes the simpler one.
