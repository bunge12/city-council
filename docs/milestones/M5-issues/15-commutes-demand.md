# M5-15: Congested travel times, commutes and residential demand

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 13.

## Goal

Congestion changes where people take jobs and how long they travel, and long commutes lower residential demand and satisfaction. See "Travel times between zones", "Job matching", "Four demand bars" and "Satisfaction" in the PRD.

## Scope

- M3's 500 m travel table is built on issue 24's congested graph with the morning peak's congested times, so job matching sees congestion and the junction delays (M5.md, the fourth risk)
- The times a rebuild reads: when a rebuild starts, it copies the congested time of every segment into state, `travelBasis`. The rows it settles read that copy, never the times in state, which a job can change part way through. The table is then a function of the roads and `travelBasis`, so a city loaded mid-rebuild builds the same table. A segment built since the copy reads its free-flow time. The copy goes in the save while a rebuild runs, as `travelLast` does (about 4 bytes a segment)
- When a rebuild starts: on a change of roads, as now, and on the first tick an assignment lands while no rebuild is running. An assignment that lands while one runs starts nothing. So the table follows congestion at the pace a rebuild allows, about every 510 ticks on the 30,000 segment city, and a road change keeps the congested times it had instead of swinging back to free-flow
- `travelLast`, the M3 copy job matching reads during a rebuild, works as it does now
- A pop's commute is the travel time from its home zone to its workplace zone in that table. The city's average commute, weighted by workers, is a running total in state, and goes in the statistics history each month
- The residential bar gains a `commute` part: the average commute less `commute.neutralSeconds`, over a scale, times its weight in `demand.json`, so commutes shorter than the neutral figure add a little and longer ones take away
- Satisfaction gains its M5 input (PRD, "Satisfaction": "Commute time, and congestion on its street, M5 to M7"): a pop's target loses points for a commute past the neutral figure and for its home street's volume over capacity at the morning peak, with both in `pops.json`
- Commute counts twice on the residential bar, through its `commute` part and through lower satisfaction on the `satisfaction` part, as the residential tax does since M4-07. Say so in the PRD's "Four demand bars", and issue 22 tunes the two weights together
- `pnpm balance` prints the average commute for each game year
- `SNAPSHOT_VERSION` and the protocol version go up for `travelBasis`, the commute total, the new demand part and the history series, with a migration and a test

## Out of scope

- The statistics panel's line and the tooltip's text in the client, which are issue 21
- Tuning the weights, beyond a first value that moves the bar visibly in the scenario test. Issue 22 tunes them

## Done when

- [ ] A test finds a rebuild started when an assignment lands and none when one is already running, and job matching reading congested times once it is ready
- [ ] A test saves mid-rebuild after an assignment landed, loads, and finds the same table on the ready tick as the run that never saved
- [ ] A scenario test congests a town's only avenue and finds the average commute rise and the residential bar's `commute` part go below zero
- [ ] The same scenario adds a bypass and finds both recover
- [ ] A test finds satisfaction lower for a pop on an overloaded street than for the same pop on a quiet one
- [ ] The migration test loads an older city and finds the new part at 0
- [ ] A replay gives the same state hash. Fixtures with buildings are recorded again for the junction delays and congested times in job matching, and `pnpm balance` before and after is in the pull request

## Notes

Say in the pull request whether the morning peak is the right period for job matching or whether the mean of both peaks is.
