# M5.7-07: Freight trips from the balance

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 06.

## Goal

Every flow of the balance is freight on a road: plant to factory, factory to shop, exports out to a connection and imports in from one. See "Local first, then trade" and "Trucks" under "M5.7" in the PRD.

## Scope

- `tripsOf` builds the freight class from issue 06's flows, one trip for each load: raw materials from a plant's zone to a factory's, goods from a factory's zone to a shop's, exports from the zone that made them to an outside connection, and imports from an outside connection to the zone that takes them
- Exports and imports split between the connections by drive, as freight to outside does today
- An import is a trip whose origin is an outside connection. The table has had outside connections as destinations only. The search starts from a connection's node as it arrives at one
- `freightOutsideShare` goes from `traffic.json`, its validation and its tests
- Office freight keeps `freightPerJob.office` and all of it goes to shops, outside the balance
- Each freight pair keeps what it carries, raw materials or goods, so the truck's card and the readouts can say. The volumes on the roads stay one freight figure
- `assignedRoute` and the client's copy of it, `segmentTrips` and `tripPopsMany` answer for pairs that start outside. Today `checkZonePair` refuses an origin past the last zone, and the job's near and grouped searches assume a zone
- Where a flow is spread over the four periods, the largest share takes the remainder, so the trips add up to the flow exactly. Today each period is rounded on its own and a pair that rounds to nothing is dropped
- A zone's freight delay now reads inbound freight too: the time of the freight it receives over the free-flow time, with what it ships
- The debug panel's counts of dropped and unserved freight follow the new flows

## Out of scope

- A truck's two cars, which is issue 08
- Money and the demand bar, which are issue 14
- The trip back empty, which the table has never held
- Drawing trucks, which is issue 15

## Done when

- [ ] Unit tests: the freight trips of a town with shops only all start at a connection, those of a town with plants only all end at one, and a town in balance has none through a connection
- [ ] A test that the freight trips in the table add up to the balance's flows, exactly
- [ ] A route test: an import loads the highway stub inbound and an export outbound
- [ ] `segmentTrips` on a stub lists pairs from outside, and `assignedRoute` gives an import's route on the sim's state and on the client's copy
- [ ] The number of freight pairs on the 500,000 city against today's 23,000, and the job's time against its window, in the pull request
- [ ] Replay fixtures with traffic are recorded again, and the pull request says which
- [ ] `e2e/` searched for steps that read freight, a freight delay or the industrial bar on a running city, and fixed

## Notes

The job is close to its window on the 500,000 city, and the PRD expects more freight pairs. If the count grows past what the window allows, lower `destinationsPerOrigin` for freight before anything else, and say so.

If this grows past one session, land the trip table and the routing from outside first, and the queries and the inbound freight delay in a second pull request under the same issue.

`freight-delay.spec.ts` and the factory scenario in `trip-tax.test.ts` read today's freight. Both move here.
