# M6-01: Bus lane and bike lane slots

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: M5.7.

## Goal

A road type can hold a bus lane and a bike lane, and the sim knows which of its directions has each. See "Road widths and the road builder" under M5.6 in the PRD, and "Cycling" under M6.

## Scope

- Two slot kinds in `roads.json` and `roads/slots.ts`. A bus lane is 3 m and runs one way, `busLane-forward` or `busLane-backward`. A bike lane is a 1.5 m half, which is a painted lane, or a whole 3 m slot, which is a protected one
- Row rules. A bus lane sits on the kerb side of its direction's lanes. A bike lane sits between the lanes and the sidewalk and serves the direction of the lanes it is beside. A road still needs at least one lane, so no road is buses only. Neither kind goes on a highway or a ramp. A ring keeps its three built-in types, and buses and bikes travel on it as on any road
- `deriveRoadType` gives, for each direction, whether it has a bus lane and its bike lane: none, painted or protected. A bus lane does not count toward a direction's lanes or its capacity
- `slotPrices` for both kinds, whole and half, each with a source year or a placeholder flag
- Three built-in types, appended so no saved city changes: a street with bike lanes (half sidewalk, half bike lane, lane, lane, half bike lane, half sidewalk), an avenue with bus lanes (sidewalk, bus lane, lane, lane, bus lane, sidewalk) and an avenue with bike lanes (sidewalk, protected bike lane, lane, lane, protected bike lane, sidewalk)
- `CreateRoadType` accepts the new kinds under the same rules
- Zoning, junction rules, speed and grade of a type are unchanged by either kind. The half sidewalks of the street with bike lanes still let both sides be zoned
- Land value and noise read each new type as the built-in type of its class, as a custom type does

## Out of scope

- Drawing them, which is issue 02
- Any effect on a bus or a cyclist, which is issues 08 and 11
- Tram track, which is M7

## Done when

- [ ] Unit tests: each new built-in type derives the lanes, capacity, bus lanes and bike lanes above, and its price is the sum of its slots
- [ ] Unit tests: a bus lane between two car lanes, a bike lane on a highway and a row with bus lanes and no lane are each refused, with a reason
- [ ] A test that upgrading a street to the street with bike lanes, and an avenue to either new avenue, keeps the road's edge and takes no lots
- [ ] The balance check accepts the file and refuses a slot kind it does not know
- [ ] A custom type with a bus lane saves and loads
- [ ] The pull request says whether the shape of state changed. If a slot code needs more room than a row has, bump `SNAPSHOT_VERSION` with a migration and a test

## Notes

The avenue with bus lanes has one car lane each way where the avenue has two, so the upgrade halves the road's capacity for cars. That is the trade the PRD wants the player to weigh.

The types and their order are a proposal. A 3-lane one-way with a bus lane and a large avenue with both kinds are easy to add later from the builder, and the tray is already long.
