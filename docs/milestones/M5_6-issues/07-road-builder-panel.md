# M5.6-07: The road builder panel

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 03, 06.

## Goal

A panel where the player builds a road type by filling slots, sees what it will carry and cost, names it and saves it. See "The builder" under "Road widths and the road builder" in the PRD.

## Scope

- A panel in M5.5's panel style, opened from the build bar, that shows a road's cross-section drawn from its slots
- The player picks a class and a kind. The kinds a class does not allow are disabled with the reason. The highway kinds show the highway lock note until `highways` unlocks
- The player fills each slot from the list: lane, sidewalk, shoulder, median, parking, verge. A lane has a direction, and a click flips it. A 3 m slot of sidewalk, shoulder, median or verge can be split into two halves
- As the slots change the panel shows lanes each way, capacity an hour, speed, whether the road can be zoned, the junction rule, and price and upkeep a metre, all from the sim's own function (issue 02), never worked out a second time in the client
- A row that breaks a rule cannot be saved, and the panel says which rule: no lane, a direction's lanes apart, the class not filled
- A name field, and Save, which sends `CreateRoadType`. A refusal shows the sim's reason
- A list of the city's custom types with their figures, how many roads and plan items use each, and Delete, which is disabled with that count while a type is in use
- The built-in types are listed too and open in the panel read-only, as a start for a new type: "Copy" fills the slots from one
- The panel says, beside Save, that a type cannot be changed once saved
- Keyboard use, labels and focus as the other panels have. The keyboard help lists the key that opens it
- A saved type is offered by the road tool, the upgrade tool and plan mode at once, with an icon drawn from its row. The client reads the table from its copy of the state: the renderer, the previews, the readouts and the cost panel look a type up there as they look up a built-in one, and a road of a custom type draws from its row as soon as it is built

## Out of scope

- The build bar's grouping by class, which is issue 08. Until it lands a custom type sits after the built-in ones
- Dragging slots to reorder them. Filling them in place is enough for a first version
- A 3D preview of the road

## Done when

- [ ] Unit tests for the panel's state: filling, flipping, splitting, each rule's message, the figures following the row
- [ ] A Playwright test builds the exit test's type (sidewalk, parking, lane, lane, parking, sidewalk on 18 m), saves it, builds a road of it, and finds the road in the picture with its parking lanes
- [ ] A Playwright test finds Save disabled for each invalid row, a duplicate name refused, and Delete disabled while a road uses the type and working once it is bulldozed
- [ ] The panel passes M5.5's type scale lint and contrast checks
- [ ] Browser evidence published as an artifact and linked on the pull request

## Notes

The cross-section is drawn in the panel as SVG from the same row the renderer reads, in the panel's own colours. It does not need the 3D scene.

Two players in a shared city may save types at the same moment. The sim's refusal of a duplicate name is the only guard that is needed, and the panel shows it.
