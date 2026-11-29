# M5-16: Trips and freight in business tax and demand

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 13.

## Goal

Business tax follows the customers a shop gets and the goods a factory ships, and freight stuck in traffic lowers industrial and commercial demand. See "Business taxes" under M4 and "What it feeds back into" under M5 in the PRD.

## Scope

- A shop's sales follow the shopping trips it receives: its share of the city's shopping trips times the residents' spending, in place of jobs filled times `salesPerJob` (M4-06). A shop customers cannot reach gets no trips and pays nothing
- A factory's output follows its freight: jobs filled times `outputPerJob.industrial`, cut by its freight's delay, the freight's congested time over its free-flow time on its routes, past a threshold in `economy.json`. The job gives each factory's delay in its output, from the freight routes it already searched (issue 13). A factory whose road does not reach outside still pays nothing, as now
- Offices keep jobs filled times `outputPerJob.office`
- The rates stay as M4 set them
- The industrial and commercial bars each gain a `freightDelay` part: the city's freight delay, weighted by freight, less 1, times its weight in `demand.json`
- The assignment's result gives each building's trips received and each factory's freight delay as running totals, so the tax sweep's daily visit reads them without a pass of its own (M4.md, "Risks to settle early")
- `SNAPSHOT_VERSION` and the protocol version go up for the new totals and parts, with a migration and a test

## Out of scope

- Office services that people travel to buy, which have no trips in v1
- Tuning, beyond first values. Issue 22 tunes them

## Done when

- [ ] A scenario test from the M5 exit test: a factory district whose freight crosses a congested bridge pays less industrial tax and reads a lower industrial bar than the same district with a clear route
- [ ] A test finds a shop with no customer trips paying nothing, and a shop's sales rising when a new street of homes joins it
- [ ] A test finds the commercial tax line's total for the month equal to the sum of the shops' daily shares
- [ ] The tax sweep's mean and worst on the scale cities, before and after, in the pull request
- [ ] A replay gives the same state hash

## Notes

The money in the M4 scenario tests moves with this change. Run them and `pnpm balance`, and put the before and after in the pull request.
