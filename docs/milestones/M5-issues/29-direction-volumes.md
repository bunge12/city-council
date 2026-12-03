# M5-29: Volumes and capacity per direction

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 13, 18. GitHub: #568.

## What's wrong now

A segment has one volume and one capacity for both directions together. A morning peak that fills an avenue's inbound lanes reads as half full. The outbound cars are slowed by a jam they are not in.

## Scope

- State holds the volume, the freight part, the congested time and the routed time for each segment, period and direction. A one-way has one direction.
- Capacity is the lanes in that direction times `capacityPerLane` times the period's hours. The BPR time is worked out per direction. The congested graph prices each edge by its own direction.
- The traffic overlay colours each side of a road by its own direction. The segment panel, land value (#481) and the cars each read the direction they need.
- The snapshot and protocol versions go up. A migration splits an old volume evenly between the two directions, with a test.
- The PRD's "Assignment" section and the Capacity row in M5.md change to match.

## Out of scope

- Delays that depend on the turn
- Queues that spill back from a full segment

## Done when

- [ ] A scenario test: a district served by one avenue is over capacity inbound and under it outbound at the morning peak, and the reverse in the evening
- [ ] The migration test and the replay test pass
- [ ] `pnpm bench` holds `assignment.job` inside its budget, with the before and after in the pull request
- [ ] Browser evidence of the overlay with a different colour on each side of a road

## Notes

The search itself should cost about the same, since it already walks edges one way. What grows is the per-segment traffic state, which doubles. That estimate is not measured.
