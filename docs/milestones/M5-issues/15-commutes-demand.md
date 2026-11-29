# M5-15: Congested travel times, commutes and residential demand

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 13.

## Goal

Congestion changes where people take jobs and how long they travel, and long commutes lower residential demand and satisfaction. See "Job matching", "Four demand bars" and "Satisfaction" in the PRD.

## Scope

- M3's 500 m travel table takes congested times from the assignment. The assignment job also returns the table's rows, from the morning peak searches it already runs, and they land with its result, so the table never starts a rebuild of its own for traffic (M5.md, the fourth risk). A change of roads still rebuilds it from free-flow times, as now, until the next job lands
- A pop's commute is the travel time from its home zone to its workplace zone in that table. The city's average commute, weighted by workers, is a running total in state, and goes in the statistics history each month
- The residential bar gains a `commute` part: the average commute less `commute.neutralSeconds`, over a scale, times its weight in `demand.json`, so commutes shorter than the neutral figure add a little and longer ones take away
- Satisfaction gains its M5 input (PRD, "Satisfaction": "Commute time, and congestion on its street, M5 to M7"): a pop's target loses points for a commute past the neutral figure and for its home street's volume over capacity at the morning peak, with both in `pops.json`
- `pnpm balance` prints the average commute for each game year
- `SNAPSHOT_VERSION` and the protocol version go up for the commute total, the new demand part and the history series, with a migration and a test

## Out of scope

- The statistics panel's line and the tooltip's text in the client, which are issue 21
- Tuning the weights, beyond a first value that moves the bar visibly in the scenario test. Issue 22 tunes them

## Done when

- [ ] A test finds the travel table's rows replaced when an assignment lands, and job matching reading them
- [ ] A scenario test congests a town's only avenue and finds the average commute rise and the residential bar's `commute` part go below zero
- [ ] The same scenario adds a bypass and finds both recover
- [ ] A test finds satisfaction lower for a pop on an overloaded street than for the same pop on a quiet one
- [ ] The migration test loads an older city and finds the new part at 0
- [ ] A replay gives the same state hash

## Notes

The travel table's rows come from one period. Say in the pull request whether the morning peak is the right one for job matching or whether the mean of both peaks is.
