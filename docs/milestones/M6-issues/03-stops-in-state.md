# M6-03: Bus stops in state

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: M5.7.

## Goal

A city holds bus stops, placed and removed by commands. A stop stands on a road and goes when the road goes.

## Scope

- Stops in state as flat typed arrays by stop id: the segment it stands on, how far along it in eighths of a metre, its position, a flag for in use, and the tick placed. At most 1,024, with freed ids reused lowest first
- `PlaceStop` at a point. The sim snaps it to the nearest ground segment of kind road within `stops.snapMetres`. It is refused with a reason where no such road is in reach, where another stop is within `stops.spacingMetres`, on a ring, a bridge, a tunnel, a ramp or an outside connection's stub, and where the treasury cannot pay
- `RemoveStop` by id. It gives nothing back and is charged nothing
- A stop serves both directions of its road. On a one-way it serves the one direction there is
- A stop follows its road. After any command that touches a segment with stops, each of those stops is looked up again at its stored position. Where a ground road of kind road still runs under it, after a split, an upgrade, a widening or a change of type, the stop moves to that segment. Where none does, the stop is removed. One hook after the command does this for every road command: `BulldozeRoad`, an upgrade to a highway, the roundabout and interchange tools, a plan built, and an undo that takes a road away
- A command that removes stops records them in its undo record, and its undo puts each back with its id. Issue 04 adds their places in their lines to the same record
- `planBulldoze` and the other road previews count the stops a command would remove, for the tag
- Price and yearly upkeep in `economy.json`, both placeholders. The price goes on the construction line. The upkeep is charged in issue 12
- `planPlaceStop` gives the snapped point, the price and any refusal, for the tool
- Deltas carry stops that changed. The protocol version goes up
- `SNAPSHOT_VERSION` goes up, with a migration that gives an older city no stops, and a test with a version 60 fixture

## Out of scope

- Lines, which are issue 04
- Bus stations, which are issue 23
- The tool and the drawing, which are issue 05
- Stops in a plan
- An undo record for `PlaceStop` and `RemoveStop` themselves

## Done when

- [ ] Unit tests for each refusal and for the snap
- [ ] A test that a stop survives its road being split, upgraded inside its class and widened, and stands on the new segment at the same place
- [ ] A test that a stop goes with a bulldozed road and comes back with the undo, with its id
- [ ] A test that a stop goes when a roundabout or an interchange replaces its road, and when its street is upgraded to a highway
- [ ] A replay fixture that places stops, bulldozes a road under one and undoes it
- [ ] A step that applies a road command on the 30,000 segment city with 1,024 stops stays inside its share of the tick, measured in the pull request
- [ ] The version 60 fixture loads

## Notes

The project owner decided on 30 December 2026 that removing a road removes its stops. The first draft of this spec kept the stop as a point that outlived its road.

The hook is what keeps this small. No road command learns about stops. Each reports the segments it touched, as it does for the traffic stamps, and the hook reads that list.
