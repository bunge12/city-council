# M5-08: Raise, lower and ramps in the road tool

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 04, 07.

## Goal

The player raises and lowers a road while drawing it and sees the height, the pillars or the tunnel mouth, and where each ramp starts and lands, in Build and in Plan. See "Overpasses, underpasses and tunnels" under M5 in the PRD.

## Scope

- Two keys step the level of the road being drawn up and down: tunnel, ground, elevated 1 and elevated 2. Page Up and Page Down are taken by camera tilt, so pick two that `ui/shortcuts.ts` leaves free and list them in the tool's tooltip and the keyboard help
- The level can change part way: stepping it while drawing sets the level at the end being placed, so a road drawn from the ground and stepped up mid-drag becomes a ramp
- The cursor shows the height in metres above the ground under it. The preview draws a raised road as a deck with its pillars, a tunnel as a dashed outline below the ground with its mouth where it meets the ground, and a ramp with marks where it starts and lands, from `planRoad`'s profile
- A refusal for clearance, a ramp too short or a street across a highway at grade shows with the sim's reason, as other refusals do
- The price follows the level, from `roadPrice` or `previewPlan`
- The debug panel's level picker goes, since the tool now does its job
- The road tool's snapping looks at roads on the level being drawn and at ground roads for a ramp's lower end

## Out of scope

- The underground view, which is issue 09. A tunnel being drawn shows in its dashed outline whatever the view

## Done when

- [ ] Unit tests for the level keys, including a level change part way that gives a ramp payload
- [ ] A Playwright test draws a highway, raises it across a street, ramps it down to the street on the far side, and finds the price shown equal to the charge
- [ ] The same test draws a tunnel in Plan mode and finds it in the plan at the tunnel level
- [ ] Screenshots of a raised road's preview with pillars, a ramp's start and landing marks, and a tunnel's outline in the pull request
- [ ] The M1 walkthrough passes with the level picker gone

## Notes

Choose keys a player can reach with the left hand while the right drags. Say in the pull request why the two chosen.
