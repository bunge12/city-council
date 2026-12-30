# M6-13: Land value near a stop

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 08.

## Goal

Ground within a walk of a served bus stop is worth more. See "Land value" in the PRD.

## Scope

- A cell gains points for the nearest stop that a running line serves, full within a near distance and falling in a straight line to nothing at a far one. Numbers in `landvalue.json`, small beside the points for water and the centre
- Derived, as every part of land value is. The stops' points sit on the pollution squares' grid or one like it, stamped when a stop gains or loses service
- A stop's service changes only when a landing writes the lines' paths, so the grid moves on landings and on `RemoveStop`
- The land value overlay's readout lists the part as "Bus stop"
- The grower's order and the values kept for buildings are told where values moved, as for noise

## Out of scope

- Points by how good the service is. A served stop is a served stop
- Rail stations, which are M7

## Done when

- [ ] Unit tests: full points beside a served stop, none past the far distance, none for a stop no line serves
- [ ] A test that a grid kept through a city's history equals one built at load
- [ ] A test that newcomers to a district with stops draw a little more wealth than to the same district without
- [ ] The land value system's tick on the scale cities with their network, against its share
- [ ] Replay fixtures recorded again, and the pull request says which

## Notes

Keep the points low. A stop costs a few thousand dollars, and a row of them must not become the cheapest way to raise a district's tax.
