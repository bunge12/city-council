# M5.7-13: Delay by turn

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 12.

## Goal

A left turn across traffic costs more than going straight. It is what turns an interchange or a one-way pair into a gain the traffic model can see. It may not fit the job's window, so it is measured first. See "Traffic that settles and queues" under "M5.7" and "Deeper traffic" under M5 in the PRD.

## Scope

- Measure first, with a throwaway version if need be: the search with routing moved from nodes to edges, on the three scale cities, each period and the whole job, against the window at 4x. The PRD estimates 2 to 3 times the search time and puts the job at about 450 ms of 1,200 ms on the 500,000 city. Post the figures on the issue before building the rest
- If the job does not fit, stop there. The PRD's answer is a job that lands two game days after it starts, and traffic then answers a new road a day later. That is the project owner's call
- A turn's kind at a junction, from the geometry of the two segments, with cross and dot products only: straight on, right, left, and back the way it came. Traffic keeps right, so a left crosses the oncoming side
- A factor for each kind by junction type in `traffic.json`: a left at signals or at a priority junction costs more than straight, a right less or the same, and a left off a one-way onto a one-way costs what a right does, since nothing comes the other way. A merge and a ring node have no left
- The search prices an edge by the edge it came from. Ties still break by id, and every sum stays on the `routeStepSeconds` grid
- Routing back the way a car came is refused at a junction, unless the node is a dead end
- `assignedRoute`, `segmentTrips` and the route tool's congested route give the same routes the pass did. The factors are fixed numbers by turn and junction type, so nothing more is kept in state than issue 11 keeps
- The travel table's rebuild takes the same costs, or stays on node costs with the reason
- Drawn cars already wait for a gap before a left at signals. Nothing changes there

## Out of scope

- Turn lanes, signal phases and banned turns
- Delay by lane
- Weaving and merge capacity on a highway

## Done when

- [ ] The measurement is on the issue, and the project owner has answered if it did not fit
- [ ] Unit tests for the turn's kind: each of the four at a right-angle junction, a skewed junction, a T, and a one-way pair
- [ ] A sim test: between two equal routes, one with a left across a busy road and one with a right, the right gets more of the traffic
- [ ] A sim test: a cloverleaf carries a highway-to-highway trip faster than the same trip through a signal junction, by more than it did before this issue
- [ ] A sim test: a one-way pair with lefts that cross nothing beats the two-way avenue it replaced at the same lanes
- [ ] The job's time on the 500,000 city against its window, and the worker's CPU over a game hour, in the pull request
- [ ] The same hash with the worker fast, late and inline
- [ ] Replay fixtures with traffic are recorded again, and the pull request says which

## Notes

A search over edges holds about three times the labels of one over nodes on a grid, which is where the estimate comes from. The trees of routes that carry cars back to the origin grow the same way.

If this grows past one session, land the turn's kind and the edge search with every factor at 1, which must give today's routes and today's hashes, and the factors in a second pull request under the same issue.
