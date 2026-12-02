# M5-27: Cars turn, queue and change lanes like cars

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 19. GitHub: #547.

## Goal

The cars from M5-19 move like cars along the routes they already have. They turn through a junction on a curve, keep a gap behind the car ahead, use every lane of an avenue, and stay on screen high enough to show which roads are busy.

## Scope

- A car's path stops where its road meets the junction (the junction's trim) and joins the next road's lane on a curve. The car takes the curve no faster than `CARS.turnGrip` allows for its radius. Speed changes at `CARS.accel` and `CARS.brake` at most, from rest at the start and to rest at the end
- A car keeps lane floor(share x lanes) of each road, its share picked at spawn, and changes lane over up to `CARS.laneChangeMetres` on a straight run
- Each frame a car slows behind the car ahead in its lane going its way, keeping `CARS.minGap` plus `CARS.headway` seconds. The path does not change, so the car only arrives later. A new car does not spawn within `CARS.spawnClear` of another
- Cars are drawn below a camera height of `CARS.highest` (900 m), fading out from `CARS.fadeFrom` (700 m). The area asked about grows with height up to `CARS.mostViewRadius`

## Out of scope

- Anything in the sim. Gap keeping only changes how cars on screen are drawn and feeds nothing back. No per-vehicle traffic simulation
- Traffic lights that stop cars, and choosing a lane ahead of a turn

## Done when

- [ ] Unit tests for the turn curve, the speed profile, lane per road and gap keeping
- [ ] The cars walkthrough passes at the new height
- [ ] Browser evidence of turns and queues on the pull request
