# M5-10: Traffic balance data and traffic zones

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: M4.

## Goal

The numbers traffic runs on are in one balance file, and every building belongs to a traffic zone joined to the road graph. See "M5 Traffic", "Traffic zones" and "Assignment" in the PRD.

## Scope

- `packages/sim/balance/traffic.json`, with a source and year on each figure or a placeholder flag:
  - the four periods, morning peak, midday, evening peak and night, with each one's length in hours and its share of commutes out, commutes home, shopping trips and freight
  - trip rates: commutes per worker a day, shopping trips per household a day by wealth, freight trips per factory job and per office job a day, and people per car for commutes and shopping
  - the BPR curve's 0.15 and its power of 4, which the code applies as two multiplications
  - assignment settings issue 13 needs: the share of each new pass blended into the volumes, and the job's start tick in the day and how many ticks after it it lands
  - the cut-offs that keep the trip table sparse: the longest drive a shopping or freight trip goes, and how many destinations each origin keeps (issue 12)
  - the traffic zone size, 250 m
- Road capacity stays `capacityPerLane` in `roads.json`. Check each type's figure against a source (the Highway Capacity Manual, or a state DOT's planning capacities) and record the source and year there
- Traffic zones: a fixed grid of 250 m squares over the map, 48 × 48. A building's zone is the square its lot's centre is in, which no road moves, as M3's travel zones do
- Each zone with a road joins the routing graph at the road nodes in it, weighted by the buildings that front each node's segments, or at its nearest road node when it has none inside. Only nodes of ground streets, avenues and one-ways count: highway, elevated, tunnel, ramp and fixed stub nodes never join a zone, so no trip starts on a highway or a deck. Derived data, kept current as roads change, never saved
- Each joining node has a start time, the drive from the zone's weighted centre to it at street speed. Issue 13 starts one search per origin zone from all its joining nodes at once with those times, never one search per node
- A loader and `checkTrafficBalance`, as the other balance files have, and the balance stamp covers the new file

## Out of scope

- Making trips, which is issue 12, and routing them, which is issue 13
- M3's travel zones and job matching, which stay as they are until issue 15 (M5.md, "Traffic zones and travel zones")

## Done when

- [ ] `traffic.json` loads and `checkTrafficBalance` fails on a period share that does not sum to one, a negative rate, or a missing source
- [ ] Unit tests find each building's zone from its lot, and each zone's joining nodes and start times on a small city, including a zone whose only road is outside it and one crossed by a highway, whose nodes are left out
- [ ] A test changes a road and finds the zones' joining nodes current
- [ ] A bench of building every zone's joining nodes on the 30,000 segment city, recorded in the pull request
- [ ] No change to the shape of state. Every replay fixture's balance stamp moves for the new file, with the reason in the pull request

## Notes

The PRD's trip rates want real figures. The US National Household Travel Survey gives trips per household by purpose, and the census gives people per car on a commute. Prefer those, with their year, over round guesses.

A zone with no road gives its buildings no trips onto the network. Issue 12 says what happens to them.
