# M5.6-05: Changing a road's width takes the buildings beside it

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 01.

## Goal

Changing a road's width, wider or narrower, buys the lots beside it at the eminent domain price, and the player sees which buildings go and what they cost before the click. A building is never moved. See "Widening takes the lots beside it" under "M5.6" in the PRD. This replaces #705.

## What happens today

An `UpgradeRoad` to a wider type moves the cells on both sides out with the new edge (issue 98). Each building's row follows its cells, so the house moves back a few metres and the city pays nothing. In three cases the building goes instead, when the cells settle, without being counted, marked or charged: a moved lot lands on another road's cells, on water or steep ground, or runs across the end of the widened stretch. `upgradeClears` counts only buildings under the wider surface itself, and the upgrade tool prices those but never marks their lots.

## Scope

- **A change of width is defined in the sim.** An upgrade changes a stretch's width when the new type's class differs from the old one's, wider or narrower. Either way the road's edge moves and the cells are relaid at it. The same class and a one-way reversed are unchanged: they keep every building where it stands
- **Narrowing takes buildings as widening does.** Decided on #830. A narrower road would pull its lots in and carry each building forward. A building is never moved, so the city buys those too, and the grower builds again on the relaid cells
- **Every building beside a stretch whose width changes is taken.** Each building with a cell on that stretch, on either side, through-lots included, and each building whose ground the relaid cells would claim once they settle. `upgradeClears` returns all of them. The claim walk runs only over the cells of the segments that change
- **They go on the command's tick**, before the road changes, as #456 does for a new road. Each is charged with `compensationFor` on the compensation line and marked `paid`. The undo record counts them, so the undo is refused with the usual reason
- **Zoning stays.** The cells are relaid at the new edge with their zone and density, and the grower builds again
- **A cap.** One upgrade takes at most `bulldozeMaxBuildings` (500). Over it, the preview and the command refuse with the count, for example "This would take 812 buildings, and one change can take 500. Change a shorter stretch." The tool does not split the drag, because one widening is one log entry and one undo step
- **The upgrade tool shows it.** While hovering or dragging, the lots it would take are drawn in red with the `clear` lot marks the road tool uses. The readout says "Clears 3 buildings, 12 residents" and splits the price into construction after the upgrade credit, compensation and total. An upgrade in flight keeps the marks it had when it was sent. `data-buildings-to-clear` counts them for the tests
- **Plans.** An upgrade item in plan mode lists the same buildings and compensation in the cost panel through `previewPlan`
- **PRD.** The older rules are already marked as changed in M5.6, and "Widening takes the lots beside it" covers narrowing since #830. Check each against what was built

## Out of scope

- Saying in the tool that an upgrade inside one class takes no lots, which is issue 08
- Buying only the front strip of a lot
- A confirmation dialog. The red lots and the price are the warning, as for the road tool

## Done when

- [ ] Unit tests: widening a built street to an avenue takes every building on both sides and charges `compensationFor` them. Narrowing a built avenue to a street does the same. An upgrade inside one class takes none. No building row survives with moved cells
- [ ] Tests for each case that goes uncounted today: a widening next to a cross street whose cells it would claim, one that moves cells onto water, and a 20 m stretch whose end cuts a lot. Each is counted by the preview, taken on the command's tick, and charged
- [ ] A randomised test of upgrades over a grown town finds that the preview's buildings are the ones the command removes, tick for tick, paused and running
- [ ] Over the cap, the preview and the command both refuse with the count
- [ ] Undo of a widening that took buildings is refused. Undo of one that took none still works
- [ ] `previewPlan` lists an upgrade item's buildings and compensation
- [ ] The bench times one `UpgradeRoad` at the cap over built ground, and the preview on a pointer move over a downtown avenue, against the 20 ms tick and the tool's frame
- [ ] Replay fixtures that widen or narrow a built road are recorded again, and their descriptions say why. Others keep their hash. `SNAPSHOT_VERSION` stays
- [ ] `e2e/` searched for upgrades to another width over built lots that expect the houses to stay, and fixed. A Playwright test hovers a street of houses with the avenue picked, sees the red lots and the count, clicks with the sim paused, and sees the buildings gone and the treasury down by the price shown
- [ ] Browser evidence published as an artifact and linked on the pull request

## Notes

With the width classes, "wider" is a comparison of two classes, which is simpler than #705's comparison of where cells start.

The cells already move with the edge, and the sim keeps that. What changes is which buildings follow them: none do on a widening. Removing them before the road changes also avoids renaming their rows for nothing.

Issue 110 kept the claim walk out of the previews because a grid at the cap made it too slow. Here it covers only the segments being upgraded. Measure it before building anything cleverer.

If this grows past one session, land the sim's rule, the charge and the cap first, and the tool's marks and readout in a second pull request under the same issue.
