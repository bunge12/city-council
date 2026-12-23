# M5.7-04: A road over capacity is drawn as a queue

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 01.

## Goal

A road far over capacity looks jammed. Today it shows two or three cars crawling along it. See "Traffic fixes in the client" under "M5.7" in the PRD.

## Scope

- Today the client draws the cars that would be on a road at one moment if the period's trips were spread evenly over it, times 1 to 3 by preset. From 100% of capacity upward the number drawn now rises with load toward a full queue, by a curve in the client's car config. A full queue is about 14 cars per 100 m in each lane
- Drawn cars have a least speed, so a road at three times capacity does not move at walking pace. The gap and queue rules the cars already follow make them stop and go
- Roads over capacity in view are filled first from the preset's cap on drawn cars. The cap does not rise
- Every car in a queue stands for a real pop: a trip the client was given for any segment it asked about whose route drives the road that way. Where those run out the queue stays short
- The queue sits on the overloaded road only. It reaches the roads behind once the sim's queues spill back, in issue 12
- The curve, the least speed and the share of a cap that queues may take are in `CARS`

## Out of scope

- Any change to volumes or times in the sim
- Trucks in the queue, which is issue 15
- A queue that blocks a junction behind it

## Done when

- [ ] Unit tests: the number drawn on a road at 80%, 100%, 150% and 300% of capacity at each preset, the least speed, and the fill order under the cap
- [ ] A unit test: a road with fewer trips given than cars to draw stays short, every car stands for a pop, and never two cars for one trip past `mostPerPop`
- [ ] A Playwright test on an avenue far over capacity counts more cars on 100 m of it than on the same avenue under capacity, and finds that every car on it stands for a pop
- [ ] Frame time in the street band at Balanced on the 500,000 city against `main`'s, in the pull request. The cap is the same, so it should not move
- [ ] The M5 walkthrough's step 12 passes: cars are still slower where a road is congested
- [ ] Browser evidence of one overloaded road before and after at each preset, published as an artifact and linked on the pull request

## Notes

Over a three hour peak a two-lane street at 150% of capacity comes to about four cars per 100 m each way. That is the arithmetic behind the empty look, and no setting fixes it short of drawing more cars than trips.

The PRD's risk table promises every car stands for a real pop. A draft of this issue made queues the one exception, with cars that stand for no pop. That was turned down on 23 December 2026 (PR 973): a queue takes trips from every road the view asked about, and stays short past them.
