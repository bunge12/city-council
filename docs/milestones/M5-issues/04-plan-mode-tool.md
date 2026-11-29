# M5-04: Plan mode in the road tool

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 02.

## Goal

The road tool gains a third mode, Plan, in which everything the road tool can do draws into a plan instead of building. See "Plan mode" in the PRD.

## Scope

- The road tool's modes are Build, Upgrade and Plan. Plan has its own button in the tool's menu and a key that is free in `ui/shortcuts.ts`
- In Plan, straight and curved roads, the angle and spacing guides, the grid tool, upgrades and marking roads or buildings for removal all work as they do in Build, and each click sends `AddPlanItems` to the plan being drawn rather than a build command. A new plan is made on the first click if none is chosen
- Planned roads, upgrades and removals are drawn as dashed outlines from the mirror's plans, in a colour of their own, at the level they would be built at. Marked buildings and roads show in the bulldoze orange, dashed
- The hover readout over a planned item says which plan it is in, who drew it and its state from `previewPlan`, flagged items with their reason
- Planned roads snap to each other and to real roads, as the sim joins them (issue 01)
- Zoning is not part of a plan: the zone tool ignores plans
- Undo in Plan takes back the last plan command
- Showing or hiding a plan is kept in the UI store, as the viewer's choice. A hidden plan's items are not drawn and cannot be picked

## Out of scope

- The cost panel, the plans list and building a plan, which are issue 05
- Raise and lower in any mode, which is issue 08. A planned road takes the debug panel's level picker as a road does now

## Done when

- [ ] Unit tests for the tool state: switching modes, the first click making a plan, and a click sending `AddPlanItems` with the payload a Build click would have sent
- [ ] A Playwright test draws a road, a curve, a grid, an upgrade and a removal in Plan and finds each drawn dashed, the treasury unchanged and the activity log naming the player for each
- [ ] The same test hides the plan and finds nothing drawn, then shows it again
- [ ] Screenshots of a plan with every kind of item in the pull request, at street and district zoom
- [ ] The M1 and M4 walkthroughs pass unchanged

## Notes

The road tool is the most used tool in the game. Keep Build exactly as it is: the mode is a switch on where a click's payload goes, not a second tool.
