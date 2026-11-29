# M5-03: Building a plan and reserving its corridor

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 02.

## Goal

The player builds a whole plan or part of it in one command, and can reserve a plan's ground so nothing grows in its way. See "Building a plan" and "Reserving the corridor" under "Plan mode" in the PRD.

## Scope

- `BuildPlan` takes a plan and a list of its items, or all of them. The sim checks the whole set with `previewPlan` and applies it as one change: one log entry, one charge on the construction, compensation and demolition lines, one undo record. It is refused as a whole if any chosen item is flagged or the treasury cannot pay the net cost. The items built leave the plan, and the rest stay
- Undo of a `BuildPlan` takes the roads back, refunds exactly what it charged, as M4-03 does for a road, and puts the items back in the plan. If the plan was deleted since, the undo makes it again with its old name and drawer. A build that took buildings cannot be undone, as for any road command since M4-09 (`took` on the undo record), and the tool says so before the click. The PRD's "removed by one undo" holds for a build that took nothing; say so in the PRD's "Plan mode" in this pull request
- `SetPlanReserved` turns a plan's reservation on or off. It is off when a plan is made
- Reserved ground is the zoning cells under the right of way of a reserved plan's road items. The grower and redevelopment build nothing new on them. A building already standing there stays and pays tax as before (M5.md, "Reserved ground"). The cells stay zoned, and painting them is allowed
- The reserved cells are derived data, worked out from the plans when they change, never saved
- A building that grows is checked against the reservation on the tick it is placed, so the result does not depend on when the derived set was last refreshed
- The undo record carries the items a build took out of the plan and the plan's name, so `SNAPSHOT_VERSION` and the protocol version go up, with a migration and a test. Issue 01 stores the reserved flag

## Out of scope

- The selection of items in the client, which is issue 05
- Building a plan in phases over time on its own. Each build is the player's command

## Done when

- [ ] A test builds a whole plan and finds the treasury moved by exactly `previewPlan`'s net cost, in one log entry
- [ ] A test builds two items of five and finds three left in the plan and the charge equal to those two items' preview
- [ ] A test finds `BuildPlan` refused whole when one item is flagged, and when the treasury cannot pay
- [ ] A test undoes a build and finds the roads gone, the treasury refunded and the items back, and again after the plan was deleted
- [ ] A test finds the undo of a build that took buildings refused
- [ ] A scenario test reserves a plan across zoned ground under positive demand for a game month and finds nothing grown on its cells, while the cells beside it fill
- [ ] A replay gives the same state hash

## Notes

A plan built from several drags over many game days is the normal case at honest prices, so make sure a part built first leaves the rest of the plan joined to the roads it built, and that the rest prices correctly afterwards.

Keep `BuildPlan` inside the tick budget for a plan as large as `gridMaxSections` allows one grid, and record the step's time on the 30,000 segment city in the pull request.
