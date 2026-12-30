# M6-23: Bus stations in state

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 09.

## Goal

A city can hold bus stations, for 6 lines or for 12, where lines start and end and riders change between them. A kerb stop takes a few lines and no more.

## Scope

- Two city-owned building types in `buildings.json`, a bus station for 6 lines and one for 12, each with a lot size, a price and a yearly upkeep, placeholders with a source to find
- `PlaceBusStation` puts one on free ground beside a ground road of kind road, as a landmark is placed. It is refused on built ground, off a road, and where the treasury cannot pay. `BulldozeBusStation` removes it
- A station has a row in the stops table, flagged as a station and tied to its building, so every line command and the job treat it as a stop. It stands on the road its lot fronts
- A line may start at a station, end at one or pass through. `CreateLine` and `SetLineStops` refuse a station that already has its 6 or 12 lines, and a kerb stop that already has `stops.mostLines`, 4
- A city saved with a kerb stop on more than four lines keeps them. The cap applies to the next change
- In the job's graph of stops, changing lines inside a station costs the next line's wait and no walk. A rider walks to a station from further than to a kerb stop, by `modes.bus.stationAccessMetres`
- A bus dwells at a station as at a stop. A line that ends at one turns round inside it, and one that ends at a kerb stop drives round the block as issue 08 routes it
- A station goes with its road as a stop does, and the road command's tag and undo record carry it. Removing a station takes it out of its lines, as removing a stop does
- The station's upkeep goes on the building upkeep line
- `SNAPSHOT_VERSION` and the protocol version go up, with a migration and a test

## Out of scope

- Placing and drawing it, which are issue 24
- Depots and a cap on buses, which are M7
- Rail stations, which are M7
- A station that buses reach on a road of its own

## Done when

- [ ] Unit tests for each refusal, for the seventh line at a small station and the fifth at a kerb stop
- [ ] A test that two lines meeting at a station carry more through riders than the same two lines meeting at two kerb stops 100 m apart
- [ ] A test that a trip on two lines still works with no station, at a shared kerb stop and by a walk between two stops, as issue 09 holds
- [ ] A test that bulldozing the station's road removes the station and shortens its lines, and the undo puts all of it back
- [ ] A replay fixture with a station and three lines through it
- [ ] The fixture of the version before loads

## Notes

The cap of four on a kerb stop is a proposal. It is what gives a station a job. If the project owner would sooner have no cap, a station is then worth its price only for the change with no walk and the longer walk riders will make to it.

Read "6 and 12 line terminals" as a cap on lines, not on buses. A count of bays that limits how many buses can stand at once would need the sim to know where each bus is, which it does not.
