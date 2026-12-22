# M5.7-02: The overlay shows an average

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: M5.6.

## Goal

The traffic overlay stops changing colour faster than a player can act on it. It colours each road by the average load of the last few game days. See "Traffic fixes in the client" under "M5.7" in the PRD.

## Scope

- The client keeps, for each direction of a road and each period, the average load of the last few game days, five as a start, updated when a landing brings that period's figures
- The overlay colours by the average. A road changes colour only when its average is past a step of `TRAFFIC_SCALE` by a margin, so a road sitting on a step does not flip
- A road built or changed starts its average again, by the stamp the sim already sends for a segment
- A period that was not routed on a day adds nothing to its average that day (#569 routes midday and night on alternate days)
- The segment readout and the traffic panel give today's figure and the average, each direction on its own line as now
- The days and the margin are in the client's overlay config
- The average is not state. It starts again on a reload, from the figures the city holds, and the overlay shows those until it has more
- The city band's lines and the district band's surfaces read the same average
- Search `e2e/` for steps that read an overlay colour after a landing and fix them here: hold the clock, or read the figure the step means

## Out of scope

- The bottleneck list, which is issue 03 and reads this average
- Routing that settles, which is issue 10 and calms the figures themselves
- Any change to what the sim sends

## Done when

- [ ] Unit tests: the average over five days, a period skipped on a day, a changed road starting again, and a road whose load swings across a step keeping one colour
- [ ] A unit test for the margin both ways: a road goes red only once its average is clearly over, and leaves red only once it is clearly under
- [ ] A Playwright test with the clock held lands several game days on a road near a step and reads one colour throughout, and the readout's two figures
- [ ] Every e2e step that read a colour after a landing passes, on WebGL 2 and on WebGPU for the newest milestone's
- [ ] The cost of colouring every road when a job lands on the 500,000 city, against M5's 5.5 ms, in the pull request
- [ ] Browser evidence: the same road over five game days before and after, published as an artifact and linked on the pull request

## Notes

A game day is 10 seconds at 1x and 2.5 at 4x. The overlay repainted on each.

Memory: five days of two directions and four periods for every segment is 40 numbers a segment, 1.2 million numbers on the 30,000 segment city, under 5 MB as 32-bit floats. Keep a running sum and the days in a ring, in typed arrays.
