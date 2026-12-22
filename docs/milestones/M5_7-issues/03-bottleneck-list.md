# M5.7-03: A list of bottlenecks

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 02.

## Goal

A panel lists the roads most over capacity, worst first, so the player knows where to look. See "Traffic fixes in the client" under "M5.7" in the PRD.

## Scope

- A button on the traffic overlay's legend opens the list, for the period the picker shows
- An entry is a stretch: neighbouring segments over capacity in the same direction are one entry. Two segments are neighbours when they share a node that joins only those two, or when one carries on from the other through a junction along the same road
- Entries are ordered by issue 02's average over capacity and by the length of the stretch, worst first. The proposal is the average ratio past 1 times the stretch's length in metres. At most 20 show
- Each entry gives the road type, the stretch's length, its average load as a percentage of capacity, and which direction
- A click moves the camera to the entry and marks the stretch on the map until another is picked or the list closes
- The list changes only when the player opens it or presses its refresh button. It does not reorder under the pointer as landings arrive
- An empty list says no road is over capacity in this period

## Out of scope

- Advice on what to build
- Junctions as entries of their own. A junction's delay shows on the roads into it once issue 11 lands

## Done when

- [ ] Unit tests for the stretches: a run of segments merged, a junction that ends a stretch, the two directions of one road as two entries, and the order
- [ ] A Playwright test opens the list on a city with one overloaded avenue, finds it first, clicks it and finds the camera over it and the stretch marked
- [ ] The list on the 500,000 city is built in under a frame's 16 ms, measured in the pull request, or built off the frame
- [ ] The panel follows the panel style and passes the keyboard and contrast checks the other panels pass
- [ ] Browser evidence of the list and a marked stretch, published as an artifact and linked on the pull request

## Notes

The list reads the client's average only. Nothing is asked of the sim.
