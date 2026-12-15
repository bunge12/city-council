# M5.6-06: Custom road types in state

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 02.

## Goal

A city holds road types its players made. They are state, so they save, replay and reach every player of a shared city. See "The builder" and "State and saves" under "Road widths and the road builder" in the PRD.

## Scope

- A flat table in state, one row a type: its class, its slot codes in a fixed-width typed array, and its name. No objects, per rule 7. The name is stored as the other names in state are (a plan's, for one)
- Two commands, each carrying a player id. `CreateRoadType` takes a name, a class and a row of slots, checks the row with issue 01's check and the kind its lanes give against the class with issue 02's rule, and adds a row. `DeleteRoadType` removes one
- A type is never edited. There is no command for it
- Commands name a road type by a string id such as `avenue`. A custom type gets a stable one from its row, for example `custom:3`, never the player's name for it. `BuildRoad`, `UpgradeRoad`, `BuildRoadGrid`, `BuildRoadPair` and plan items take it as they take a built-in id
- `DeleteRoadType` is refused while any segment or any plan item uses the type, with a reason that says how many of each. It is also refused while an undo record names the type, since undoing a bulldoze would rebuild a road of a type that is gone. The reason says so
- At most 32 custom types a city, the figure in `roads.json`. The 33rd is refused with the reason
- A name is trimmed, has a length limit, and must differ from every built-in and custom name in the city
- Custom types take ids from a fixed base above the built-ins, held in `roads.json`, so a built-in type appended in a later milestone never collides with one in a saved city. Check the array that stores a segment's type is wide enough for the base plus 32, and widen it in the migration if it is not
- Every place the sim looks a type up by id reads through one function that serves built-in and custom types alike: build checks, costs, upkeep, cells, routing capacity, junction types, the unlock of a highway kind. The highway rules and the carriageways go by kind (issue 04), so a custom highway or ramp obeys them
- A custom type of the highway or highway ramp kind is locked until `highways` unlocks, as the built-in ones are
- Both commands are free, appear in the activity log, and are not undone by `Undo`, which is for road changes
- `SNAPSHOT_VERSION` goes to 52, with a migration that adds the empty table and its test. `PROTOCOL_VERSION` moves if a new command type moves it: look at what `BuildRoadGrid` did
- The client's copy holds the table and gets its changes by delta

## Out of scope

- The builder panel, which is issue 07. This issue is tested through commands
- Storing the built-in types in the table. They are rows of slots in `roads.json` and go through the same lookup, so one code path serves both. In state they would stop following the balance file, and every type a later milestone adds would need a migration of every saved city
- Sharing a type between cities, or exporting one
- Roles: who in a shared city may create or delete a type waits for M10

## Done when

- [ ] Tests create a type, build a road of it, and read back its width, lanes, price and capacity
- [ ] Tests refuse an invalid row, a kind its class does not allow, a duplicate name, the 33rd type, and a highway kind before the milestone
- [ ] Tests refuse deleting a type a segment uses and one a plan item uses, and delete it once both are gone
- [ ] A test refuses deleting a type an undo record names, and deletes it once that record has gone. A deleted type's id is not handed to a new type in a way that makes a replayed log build the wrong road
- [ ] Tests hold a custom highway and a custom ramp to the highway junction rule and the carriageway rule (M5-32)
- [ ] A `v52.json` is added to `fixtures/snapshots`, and the older ones stay byte for byte
- [ ] A migration test opens a version 51 save and finds an empty table
- [ ] A save with custom types and roads of them loads to the same state hash, and a replay fixture creates a type, builds with it, upgrades to it and deletes another
- [ ] The state serialises at every tick with the table full
- [ ] The bench shows the type lookup costs nothing measurable on the 30,000 segment city: routing, build checks and the grid against `main`'s

## Notes

Rule 10 keeps balance numbers in data. A custom type holds no numbers of its own: only a class and slot codes. Its speed, capacity and price are worked out from `roads.json` by issue 02's function every time, so a change to a slot's price reprices custom roads with the built-in ones.

The assignment job copies what it reads out of state when it starts (M5-11). A type created or deleted while a job runs must not change that job's output: check what the job copies.
