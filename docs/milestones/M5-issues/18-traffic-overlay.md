# M5-18: Traffic overlay and where a segment's traffic goes

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 13.

## Goal

The player sees which roads are congested, in any period, and where a road's traffic comes from and goes to. See "What the player sees" under M5 and "Zoom bands" in the PRD.

## Scope

- A traffic overlay in `OVERLAYS`, with its own button and a free key. It colours each road segment by volume over capacity in a scale from free to over capacity, with a legend
- The road meshes have no way to change colour today: they are one merged mesh per chunk with each type's colour baked in. Add a per-segment colour the overlay can set without rebuilding the chunk's geometry, and say in the pull request how it was done
- In the district band traffic shows as colour on the road, as the PRD's zoom band table says, even with the overlay off. In the city band only arterials and highways show, as coloured lines
- A period picker with morning peak, midday, evening peak and night, morning peak by default. The choice is the viewer's and lives in the UI store
- A click on a segment with the overlay on opens a panel: the segment's volume, capacity and congested time in the chosen period, and where its traffic comes from and goes to, by zone, marked on the map. The breakdown is worked out on request in the assignment's worker from the last job's input (M5.md, "Where the traffic on a segment comes from") and never kept in state
- The hover readout over a road gives its volume and capacity in the chosen period

## Out of scope

- Cars, which are issue 19

## Done when

- [ ] Unit tests for the colour scale and the period picker's state
- [ ] A Playwright test runs a town a game day, turns the overlay on and finds the busy avenue coloured over capacity and a quiet street free, switches to the evening peak and finds the colours change
- [ ] The same test clicks the avenue and finds the panel's origins and destinations, and their marks on the map
- [ ] The breakdown's time on the 500,000 city in the pull request
- [ ] Screenshots of the overlay in each band and of the segment panel in the pull request
- [ ] Frame time with the overlay on, in each band at Low, recorded in the pull request

## Notes

The game keeps running while the test reads the overlay, and a new assignment can land between two reads. Pause the sim for steps that compare figures.
