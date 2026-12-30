# M6-03: Bus stops in state

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: M5.7.

## Goal

A city holds bus stops, placed and removed by commands, and each stop knows the road it serves.

## Scope

- Stops in state as flat typed arrays by stop id: position in eighths of a metre, a flag for in use, and the tick placed. At most 1,024, with freed ids reused lowest first
- `PlaceStop` at a point. The sim snaps it to the nearest ground segment of kind road within `stops.snapMetres` and stores the snapped point at the road's edge. It is refused with a reason where no such road is in reach, where another stop is within `stops.spacingMetres`, on a bridge, a tunnel, a ramp or an outside connection's stub, and where the treasury cannot pay
- `RemoveStop` by id. It gives nothing back and is charged nothing
- The road a stop serves is derived, not state: the nearest ground segment of kind road within `stops.reachMetres` of the stored point, the lower id on a tie, and how far along it. It is worked out at load and again for the stops near any segment a road command touched. A stop with none in reach serves no road
- Price and yearly upkeep in `economy.json`, both placeholders. The price goes on the construction line. The upkeep is charged in issue 12
- `planPlaceStop` gives the snapped point, the price and any refusal, for the tool
- Deltas carry stops that changed. The protocol version goes up
- `SNAPSHOT_VERSION` goes up, with a migration that gives an older city no stops, and a test with a version 60 fixture

## Out of scope

- Lines, which are issue 04
- The tool and the drawing, which are issue 05
- Stops in a plan
- An undo record for either command

## Done when

- [ ] Unit tests for each refusal and for the snap
- [ ] A test that a stop survives its road being split, upgraded, replaced by a roundabout and widened, and serves the new segment
- [ ] A test that a stop whose road is bulldozed serves no road, and serves one again after the undo
- [ ] A replay fixture that places and removes stops
- [ ] A step that applies a road command on the 30,000 segment city with 1,024 stops stays inside its share of the tick, measured in the pull request
- [ ] The version 60 fixture loads

## Notes

M6.md, "A stop belongs to the ground", says why a stop is a point. If the project owner picks the other answer, this issue changes most: a stop then holds a segment id and an offset, and `BulldozeRoad`, the split, the upgrade and their undo records each carry stops.

A stop serves both directions of its road. On a one-way it serves the one direction there is.
