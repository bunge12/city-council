# M6-07: The split, with walking

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: M5.7.

## Goal

The trip table splits each pair's trips between modes by what each costs, and walking is the first mode beside the car. See "M6 Public transport: buses" in the PRD.

## Scope

- A `modes` block in `traffic.json`: the PRD's perceived time weights, a value of time for each wealth band, a driving cost a kilometre, the parking curve, walking speed, the walking detour factor, the longest walk, and the split's sharpness. Each with a source year or a placeholder flag
- In `tripsOf`, for each pair of zones, each of commutes and shopping, and each wealth band, a cost in perceived seconds for each mode offered:
  - Driving: the travel table's time at the congested weight, plus parking's search time at the parking weight, plus the driving cost and the parking price turned into seconds by the band's value of time
  - Walking: the straight line between the zones' centres times the detour factor, over the walking speed, at the walking weight. Offered where the travel table has a route and the walk is no longer than the longest walk. A pair inside one zone walks a fixed short distance
- Parking at a destination zone rises with its jobs and residents by a curve of points in `traffic.json`, read in straight lines between the points
- The split. A mode's weight is 1 over (1 plus (its cost over the cheapest cost, less 1, times the sharpness) squared). Its share is its weight over the sum, in whole thousandths, with the remainder to the largest share and the lower mode id on a tie
- The table gains a wealth band on each commute and shopping row's cars, or the split is applied as the row is built. Either way only the driving share becomes cars, at today's people per car
- Walking trips are kept by pair, sparse, in people, for the client's questions and for issue 15. They load no road
- State keeps, as each landing leaves them, the day's trips by mode for the city, and for each traffic zone its trips out by mode
- The statistics history gains a series for each mode's share of the day's trips, in whole thousandths
- Shop sales and the commercial tax count shop trips by every mode
- `segmentTrips`, `tripPopsMany` and `assignedRoute` answer for the driving share, and a new question lists a zone's walking trips
- A saved city opens as it was and walks from its first landing
- `SNAPSHOT_VERSION` and the protocol version go up, with a migration and a test

## Out of scope

- The bus and the bike, which are issues 09 and 11
- A commute time by mode for job matching, demand or satisfaction
- Drawing anyone, which is issue 15
- Freight, which stays a truck

## Done when

- [ ] Unit tests of the split: two modes at equal cost take half each, a mode at twice the cheapest cost takes a small share, shares add up to 1,000, and the result is the same on a second run
- [ ] A test that a high wealth pair drives more than a low wealth pair on the same trip
- [ ] A test that a destination zone full of jobs walks more and drives less than an empty one the same distance away
- [ ] A test that a dense mixed district makes several times the share of its trips on foot that a district of houses does
- [ ] A test that the share on foot falls with distance without a jump where a pair crosses from one travel zone to the next
- [ ] On the three scale cities: the share of trips on foot, the change in total car trips, and the worst and mean change in a segment's morning load, in the pull request
- [ ] The job's longest path on the 500,000 city against `assignment.job`, in the pull request
- [ ] Shop sales on the standard cities before and after, in the pull request
- [ ] Replay fixtures with traffic are recorded again, and the pull request says which
- [ ] The sim's tests and `e2e/` searched for steps that assume every trip is a car, and fixed. Each walkthrough the change reaches run on both backends

## Notes

This is the issue that moves every city. Read "Saved cities change on their first landing" and "Coarse times for short trips" in M6.md first.

No national figure is the target for the share on foot. The project owner asked on 30 December 2026 that walking not be tuned to US travel surveys. Judge the shape here: the share falls smoothly with distance, nearly every trip under a few hundred metres is on foot, almost none past the longest walk, and a dense mixed district walks several times more than a district of houses. Report the scale cities' shares and leave the level to issue 21.

If this grows past one session, land the split and the walking table first with shop sales, and the zone figures, the statistics series and the new question in a second pull request under the same issue.

If #1048 is still open, fix it first. This issue cannot tell its own cost from that one's.
