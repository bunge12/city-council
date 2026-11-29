# M5-06: Highways, elevated roads and tunnels in the sim

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 02.

## Goal

The player can build highways, and any road can be built raised or in a tunnel, each at its own price and with its own effect on the ground. See "Overpasses, underpasses and tunnels" under M5 and "Levels and grade separation" under M1 in the PRD.

## Scope

- The highway type in `roads.json` becomes buildable. It already has 6 lanes, 100 km/h, 2,000 vehicles per lane per hour, a 6 percent grade and $18,000 a metre. It is not zonable and has no sidewalk
- Where a highway meets another road (M5.md, "Where a highway may meet another road"): a highway may end on a node of any road, as an outside connection's stub does, and meet another highway anywhere. Along a highway's length only highway segments may join it, so the ramps that join it are highway segments too (issue 07). A street, avenue or one-way may not end on a highway's side or cross it at grade, and is refused with a reason that says to use a ramp, or to raise or lower one of the two. `planRoad`, `planRoadGrid` and `planUpgrade` lift the "cannot be built yet" refusal for highways and add these
- Highways unlock at a population milestone in `progression.json`, through the unlock registry from M4-12, as the PRD's "Progression" says milestones unlock road types. The road tool shows the type locked before then. Tests, the generators and the walkthroughs credit milestones with `creditMilestones`, as since M4-12
- A freeway cost-sharing program, opened by a later milestone, pays a share of a highway's construction as a grant, registered in issue 02's registry with its share in `progression.json` and its source (M5.md, "Highways, unlocks and the freeway program")
- Prices for raised and buried roads in `roads.json`: an `elevated` and a `tunnel` multiplier on the build cost per metre, and on demolition, each with a source and year, or a placeholder flag where none is found, as the PRD's "Still to price" says. Upkeep follows the build cost, as M4 does for bridges
- An elevated road takes the buildings under its deck with eminent domain, as a ground road takes those on its right of way (M5.md, "What an elevated road does to the ground under it"). The cells under it grow nothing while it stands. A tunnel takes no buildings and leaves the cells as they were
- `roadPrice` and `previewPlan` price every level, so the road tool, the plan panel and the charge agree
- An elevated road and a tunnel get no zoning cells and bound no block, as M1 already holds. Check both with tests now that the player can build them
- Upgrade between levels is not allowed in M5: changing a road's level is a bulldoze and a new road. The upgrade tool says so
- No change to the shape of state: what is unlocked is derived from the milestones reached. Prices, the unlock and the program are balance, so the balance stamp and every fixture's stamp move

## Out of scope

- Ramps, which are issue 07. Until then a road is at one level along its length, and a raised road meets the ground only at a bridge's bank or a node at its own level
- The control that raises and lowers a road in the tool, which is issue 08
- Noise and land value along a raised road or at a tunnel's mouth, which are issue 17
- The underground view and picking a tunnel, which are issue 09

## Done when

- [ ] Unit tests build a highway, refuse a street across it at grade and a street ending on its side, and build the street across it as an overpass
- [ ] A test finds a highway refused before its milestone and the grant paid on its construction once the program opens
- [ ] A test prices a raised road and a tunnel of the same length and finds each its multiple of the ground road
- [ ] A test builds an elevated road over a row of houses and finds the compensation charged and the houses gone, and a tunnel under the same row and finds nothing charged and the houses standing
- [ ] A test finds no zoning cells on a highway, an elevated road or a tunnel
- [ ] The M1 to M4 walkthroughs pass, and the replay fixtures are recorded again for the new balance stamp, with the reason in the pull request
- [ ] A replay gives the same state hash

## Notes

M1 left the debug panel's road level picker in place so overpasses are ordinary logged commands. Tests use it, or the payload's `level`, until issue 08 gives the player a control.

Price the elevated road and the tunnel by lane-metre if the source does, and say in the pull request which figure the multiplier came from.
