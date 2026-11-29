# M5-02: Checking and pricing a plan

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 01.

## Goal

One function says, for the city as it is now, what a plan would cost and which of its items can still be built. The cost panel, the build command and the grid tool all read it. See "The cost panel" and "A plan stays live" under "Plan mode" in the PRD.

## Scope

- `previewPlan(state, plan, items?)`, exported from the sim entry, gives the PRD's lines for the whole plan or a chosen set of its items: construction by road type and level, eminent domain with each building in the way and its compensation, grants, net cost, the treasury and the credit still available beside it, and the change in yearly upkeep
- It rehearses the items on a copy, as `previewBuildRoad` does for one road: removals and upgrades first, since they name stretches of roads that exist now, then the roads in the order they were drawn, so planned roads join each other and the city as they would if built. The prices are `roadPrice`'s and the compensation `compensationFor`'s, so the figure the panel shows is the figure issue 03 charges
- Each item gets a state: buildable, or flagged with the reason. An item is flagged when the sim would refuse it now (a slope, a crossing without clearance, a landmark in the way, a grid item over a building) or when what it names is gone: an upgrade or removal whose stretch no longer exists, or a road whose planned end met a road that has since been bulldozed. A flagged item adds nothing to the totals and says why
- Money is checked for the plan or the chosen items as a whole, never per item: the preview says whether the treasury, down to the overdraft, covers the net cost, and how far short it falls
- Grants: a registry of cost-sharing programs, each a share of construction for a road type or network and opened by a milestone. M5 registers one for highways if issue 06 adds it (M5.md, "Highways, unlocks and the freeway program"). With no program open the line reads $0
- The upkeep change is the yearly upkeep of the roads the plan adds less that of the roads it removes or replaces, each type's build cost times its `upkeepShare` in `roads.json`
- The credit still available is the credit limit less the open loans' balances (M4-11)
- The grid tool's preview becomes a small plan: `previewBuildRoadGrid` is rewritten over `previewPlan` with the grid's streets as items flagged as from a grid, and gives the answers it gives now, a grid over a building refused included. The PRD's "The grid tool's preview becomes a small plan"
- The function runs on the mirror as well, so the client never prices a plan in its own arithmetic. A large plan priced on every delta would hold the main thread: a grid at the cap already takes tens of milliseconds to rehearse. So the preview keeps, for each plan, the chunks its items touch, and the client prices it again only when a delta changes one of them or the treasury

## Out of scope

- The command that builds a plan, which is issue 03
- Showing any of it, which are issues 04 and 05
- Elevated and tunnel prices, which are issue 06. Until then a raised item costs what the same road on the ground does, as now

## Done when

- [ ] Unit tests price a plan of one road, a plan of roads joined to each other, an upgrade and a removal, and find each line equal to the single-road previews they replace
- [ ] A test plans a road that cuts a stretch the same plan upgrades, and finds both priced, the upgrade rehearsed first
- [ ] A test grows a building in a plan's path and finds the eminent domain line risen by its compensation
- [ ] A test bulldozes a road a plan upgrades and finds that item flagged with the reason
- [ ] A test finds a plan short of money reported as a whole, with no item flagged for it
- [ ] The grid tool's tests and the M1 and M4 walkthroughs pass unchanged
- [ ] A bench of `previewPlan` on a plan of 200 items on the 30,000 segment city, recorded in the pull request with its mean and worst
- [ ] No change to sim state, the snapshot version or the protocol version

## Notes

If the 200 item bench is over a frame's budget on the main thread even with the chunk check, move the preview to a query to the sim worker, as issue 25 adds for the assignment, and say so in the pull request.
