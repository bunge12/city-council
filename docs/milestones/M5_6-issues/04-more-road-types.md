# M5.6-04: Three more road types

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 02, 03.

## Goal

A large avenue, a 3-lane one-way and a one-way highway, so a player has something between an avenue and a highway and can build one carriageway of a highway on its own. See "More road types" under "M5.6" in the PRD. This replaces #703, which was written before the width classes.

## Scope

- Three built-in types appended to `roads.json`, so the existing five keep their ids. Each is a name, a class, a kind and a row of slots
  - `largeAvenue`, "Large avenue". Large class, road: sidewalk, six lanes, sidewalk. $4,200 a metre
  - `oneWay3`, "3-lane one-way". Small class, road: a 1.5 m sidewalk, three lanes one way, a 1.5 m sidewalk. $2,100 a metre
  - `highwayOneWay`, "One-way highway". Small class, highway: shoulder, two lanes one way, shoulder. $6,000 a metre
- Their numbers come from issue 02's table. The large avenue takes the avenue's speed, capacity a lane, grade and radius. The 3-lane one-way takes the one-way's. The one-way highway takes the highway's and unlocks with `highways`
- The one-way highway counts as a highway for every highway rule. A junction of highway segments may hold one-way highways and highway ramps, and nothing else joins one along its length. A 6-lane highway can split into two of them at a merge. `BuildRoad`, `UpgradeRoad` and `Undo` all count by this rule. The carriageway code (`carriageways.ts`) asks for the highway and the ramp by their ids today. It asks by kind from here on, which issue 06's custom highways need too
- Traffic. The large avenue and the 3-lane one-way have signals and start trips. The one-way highway merges and starts none
- Upgrades. Any type upgrades to any other. A two-way road made one-way runs from A to B
- The road tool, the upgrade tool and the plan cost panel offer all three. Keys Shift+X, Shift+C and Shift+J, listed in the keyboard help. The one-way highway shows the highway lock note until it unlocks
- Issue 03 draws them from their rows. This issue checks the pictures, and that the city band draws the large avenue as an avenue line and the one-way highway as a highway line
- PRD: the road type table and the highway junction rule

## Out of scope

- The build bar grouped by class, which is issue 08. Until it lands the three types sit beside the others
- A planted median, and more lane counts. A player builds those in the road builder
- Interchange templates that use the one-way highway

## Done when

- [ ] Tests build each type and read back its lanes, direction, width and price a metre, on the ground and raised
- [ ] Tests let a one-way highway join a highway at a merge and refuse a street, avenue and one-way there, through `BuildRoad`, `UpgradeRoad` and `Undo`
- [ ] A test refuses a one-way highway before the highways milestone and builds one after it
- [ ] Tests give the junction types: large avenue and 3-lane one-way are signals, a one-way highway on a highway is a merge
- [ ] A test zones cells along a large avenue and a 3-lane one-way, and finds none along a one-way highway
- [ ] An assignment test where an avenue over capacity upgraded to a large avenue carries more and lowers the commute
- [ ] Replay fixtures move only with the balance stamp. `SNAPSHOT_VERSION` stays
- [ ] A Playwright test picks each type by key, builds it and upgrades a street to a large avenue
- [ ] Browser evidence of each type at street and district zoom, and a highway split into two one-way highways, published as an artifact and linked on the pull request

## Notes

The 3-lane one-way is the weakest of the three. It adds half again the 2-lane one-way's capacity and nothing else. It stays because a pair of them is the usual downtown grid, and after issue 02 it is one row in a JSON file.

Issue 11 appends the roundabout rings to the same list. Whichever of the two lands second takes the next ids.

Until issue 05 lands, an avenue upgraded to a large avenue still moves its lots back, as every widening does today.
