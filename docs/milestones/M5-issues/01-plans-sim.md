# M5-01: Plans in the sim

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: M4.

## Goal

A city can hold named plans of road changes that are not built, saved with the city and changed only by commands. See "Plan mode" under "M5 Traffic" in the PRD.

## Scope

- `SimState` gains plans: each has an id, a name, the player who made it, whether its corridor is reserved (off, used by issue 03), and a list of items. Kept flat, as rule 7 says: plan rows and item rows in typed arrays indexed by id, with names in one string table
- An item is one proposed change, stored by geometry so it survives the city changing under it: a road (start, end, control point, type, level at each end), an upgrade (a stretch of road named as `BulldozeRoad`'s `sections` name one, with each segment's ends checked as since #94, and the new type), or a removal (a stretch the same way, or a building by its lot)
- A grid drawn in plan mode is stored as the streets `planRoadGrid` gives, one road item each, so building part of it needs nothing grid-specific. Each carries a flag that it came from a grid, because a grid never demolishes (M4-09): issue 02 refuses such an item where it would cover a building, as `previewBuildRoadGrid` does, rather than pricing the building's compensation
- Planned roads join each other and real roads by position, as `BuildRoad` does: a planned end within `mergeDistance` of another planned end or a real node meets it
- Commands, each carrying the player id: `CreatePlan` (name), `RenamePlan`, `DeletePlan`, `AddPlanItems` (a list, so one grid or one drag is one log entry), `RemovePlanItems`. Each is free, never touches the treasury, and is refused with a reason for an unknown plan, an empty name, a name over 60 characters, or more items than `plans.maxItems` in a new `plans` section of `roads.json`
- Undo takes back a plan command as it does a road command
- Plans go in the snapshot and the delta when they change. The mirror holds them
- `SNAPSHOT_VERSION` and the protocol version go up. The migration gives an older city no plans, with a test

## Out of scope

- Checking and pricing an item, which is issue 02
- Building a plan and reserving its ground, which is issue 03
- Any tool or panel, which are issues 04 and 05
- Whether a plan shows on screen. That is the viewer's choice and lives in the client (M5.md, "Plan visibility")

## Done when

- [ ] Unit tests create, rename and delete plans, and add and remove items of each kind
- [ ] A test finds each command refused for each reason above, with the state unchanged
- [ ] A test finds the treasury unchanged by every plan command
- [ ] A test undoes each plan command
- [ ] The migration test loads a city of the version before and finds it unchanged apart from an empty plan list
- [ ] A replay gives the same state hash, and a city saved with plans resumes to the same hash

## Notes

The PRD calls plans shared: every player sees every plan and who drew it. That falls out of plans being state. Roles arrive in M10, and until then every command comes from the one local player.

Keep the item format open to rail track, which joins plan mode in M7, by storing the network beside the road type.
