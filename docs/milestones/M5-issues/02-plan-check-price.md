# M5-02: Checking and pricing a plan

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 01.

## Goal

One function says, for the city as it is now, what each plan item would cost and whether it can still be built. The cost panel, the build command and the grid tool all read it. See "The cost panel" and "A plan stays live" under "Plan mode" in the PRD.

## Scope

- `previewPlan(state, plan, items?)`, exported from the sim entry, gives the PRD's lines for the whole plan or a chosen set of its items: construction by road type and level, eminent domain with each building in the way and its compensation, grants, net cost, the treasury and the credit still available beside it, and the change in yearly upkeep
- It rehearses the items in order on a copy, as `previewBuildRoad` does for one road, so planned roads join each other and the city as they would if built. The prices are `roadPrice`'s and the compensation `compensationFor`'s, so the figure the panel shows is the figure issue 03 charges
- Each item gets a state: buildable, or flagged with the reason the sim would refuse it now (a road it joins is gone, a building it would need cleared is a landmark, a slope, the overdraft). A flagged item adds nothing to the totals and says so
- Grants: a registry of cost-sharing programs, each a share of construction for a road type or network, empty in M5. The line reads $0. M7 and later register programs
- The upkeep change is the yearly upkeep of the roads the plan adds less that of the roads it removes or replaces, from `upkeepShare`
- The credit still available is the credit limit less the open loans' balances (M4-11)
- The grid tool's preview becomes a small plan: `previewBuildRoadGrid` is rewritten over `previewPlan` with the grid's streets as items, and gives the same answers it does now. The PRD's "The grid tool's preview becomes a small plan"
- The function runs on the mirror as well, so the client never prices a plan in its own arithmetic

## Out of scope

- The command that builds a plan, which is issue 03
- Showing any of it, which are issues 04 and 05
- Elevated and tunnel prices, which are issue 06. Until then a raised item costs what the same road on the ground does, as now

## Done when

- [ ] Unit tests price a plan of one road, a plan of roads joined to each other, an upgrade and a removal, and find each line equal to the single-road previews they replace
- [ ] A test grows a building in a plan's path and finds the eminent domain line risen by its compensation
- [ ] A test bulldozes a road a planned road ends on and finds that item flagged with the reason
- [ ] The grid tool's tests and the M1 and M4 walkthroughs pass unchanged
- [ ] A bench of `previewPlan` on a plan of 200 items on the 30,000 segment city, recorded in the pull request with its mean and worst
- [ ] No change to sim state, the snapshot version or the protocol version

## Notes

A plan stays live because the panel calls this function again whenever the mirror changes under it. Say in the pull request how often the panel calls it on a busy city, and whether that needs a cache keyed on the chunks the plan touches.
