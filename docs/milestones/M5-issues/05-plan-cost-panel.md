# M5-05: The plan cost panel and the plans list

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 03, 04.

## Goal

The player sees what a plan costs while drawing it, compares plans, and builds all or part of one. See "The cost panel", "Several plans" and "Building a plan" under "Plan mode" in the PRD.

## Scope

- A cost panel opens with the Plan switch. It shows the plan's lines from `previewPlan`: construction by road type and level, eminent domain, grants, net cost against the treasury and the credit still available, and the change in yearly upkeep. Net cost past what the treasury and the overdraft cover shows in the warning colour
- The buildings eminent domain would take are highlighted on the map while the panel is open, and hovering one gives its compensation
- The panel follows the city: when the mirror changes, it prices the plan again, so a building grown in the path raises the line and a flagged item shows with its reason
- A plans list names every plan with who drew it and its net cost. The player renames, deletes, shows or hides each, and switches which one Plan draws into. Two plans can show at once with their costs side by side
- A selection of items: click or drag over planned items to choose them, and the panel prices the selection as well as the whole plan. "Build selected" and "Build all" send `BuildPlan`, with the "money spent" sound, and are disabled with the reason when the sim would refuse. A selection that takes buildings says it cannot be undone
- A "Reserve corridor" switch on each plan sends `SetPlanReserved`. While on, the reserved cells show hatched in the zoning overlay
- Plans and their names come back after a reload. Which ones show is remembered per browser

## Out of scope

- Any figure worked out in the client. Every number comes from `previewPlan` on the mirror
- The traffic a plan would cause, which the PRD leaves out of the first version

## Done when

- [ ] Unit tests for the panel's lines and warning state from a preview
- [ ] A Playwright test draws a plan through a town and finds the panel's net cost equal to construction plus eminent domain less grants, and the buildings in the way highlighted
- [ ] The same test lets a building grow in the path and finds the eminent domain line risen, then bulldozes a road the plan upgrades and finds the item flagged
- [ ] The same test draws a second plan, names both, compares them, reserves the second and finds nothing grow on its cells over a few game days
- [ ] The same test builds a selection with nothing in its way and finds the treasury dropped by exactly the selection's net cost, in one log entry, then undoes it
- [ ] Screenshots of the panel, the list with two plans and the reserved corridor in the pull request

## Notes

The walkthrough's steps 1 to 5 are this issue's test in longer form. Write the test so the close-out can reuse it.

The game keeps running while a plan is drawn, so a test that reads a figure twice and expects it unchanged must pause the sim for that step (CLAUDE.md).
