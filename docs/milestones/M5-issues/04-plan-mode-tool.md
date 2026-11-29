# M5-04: Plan mode in the road tools

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 02.

## Goal

A Plan switch turns every road tool into a drafting tool: what it would build, upgrade or remove goes into a plan instead. See "Plan mode" in the PRD.

## Scope

- The road, grid, upgrade and bulldoze tools are separate tools in the client (`ToolId`), and the road tool's "mode" already means how it draws: straight, curved or continuous (`DrawMode`). So Plan is a switch beside them in the build dock, with a free key in `ui/shortcuts.ts`, not another draw mode. The PRD's three modes, Build, Upgrade and Plan, are the road and upgrade tools with the switch off and the same tools with it on. Say so in the PRD's "Plan mode" in this pull request
- With Plan on, straight and curved roads, the angle and spacing guides, the grid tool, upgrades and the bulldozer's roads and buildings all work as they do with it off, and each click sends `AddPlanItems` to the plan being drawn rather than the command it would have sent. A new plan is made on the first click if none is chosen
- Planned roads, upgrades and removals are drawn as dashed outlines from the mirror's plans, in a colour of their own, at the level they would be built at. Marked buildings and roads show in the bulldoze orange, dashed. The outlines are their own layer, built per chunk as the road preview is, not part of the road meshes
- The hover readout over a planned item says which plan it is in, who drew it and its state from `previewPlan`, flagged items with their reason
- Planned roads snap to each other and to real roads, as the sim joins them (issue 01)
- Zoning is not part of a plan: the zone tool ignores plans
- Undo with Plan on takes back the last plan command
- Showing or hiding a plan is kept in the UI store, as the viewer's choice. A hidden plan's items are not drawn and cannot be picked

## Out of scope

- The cost panel, the plans list and building a plan, which are issue 05
- Raise and lower in any tool, which is issue 08. A planned road takes the debug panel's level picker as a road does now

## Done when

- [ ] Unit tests for the tool state: the switch, the first click making a plan, and a click sending `AddPlanItems` with the payload the same click would have sent with Plan off, for each of the four tools
- [ ] A Playwright test draws a road, a curve, a grid, an upgrade and a removal with Plan on and finds each drawn dashed, the treasury unchanged and the activity log naming the player for each
- [ ] The same test hides the plan and finds nothing drawn, then shows it again
- [ ] Screenshots of a plan with every kind of item in the pull request, at street and district zoom
- [ ] The M1 and M4 walkthroughs pass unchanged

## Notes

The road tool is the most used tool in the game. Keep it as it is with the switch off: the switch changes where a click's payload goes, not how the tool draws.

If the dashed layer and the hover states make this more than one pull request, split them into an issue of their own and say so on GitHub.
