# M5.7-11: Junction delay that grows with load

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 10.

## Goal

A busy signal costs more than a quiet one. A junction's delay is its type's seconds times a factor that rises with the load on the roads entering it. See "Traffic that settles and queues" under "M5.7" in the PRD.

## Scope

- A curve in `traffic.json` under `junctions`: the factor by the load entering a junction, 1 at no load. Points joined by straight lines, so the arithmetic is the kind rule 6 allows
- The load entering a junction in a period is the volume over capacity of the directions of its segments that drive into it, the fullest one or their mean weighted by capacity. Propose one, with the reason
- The factor is worked out from the blended volumes a landing leaves, for each junction and period, and the next day's routing reads it. A landing is spread over four ticks, each writing every fourth segment, and a junction needs all its roads. So the factor is worked out in the job, after the blend, and lands with the last part
- A merge, a priority junction, signals and a roundabout's ring node all take the factor. A node of two roads still has no junction and no delay
- `assignedRoute` must still give the route the last pass gave. A landing overwrites the volumes that priced that pass's delays, so the delays the last pass routed on are kept in state beside `routed`, by junction and period. `SNAPSHOT_VERSION` goes up, with a migration that fills them with each type's flat seconds and a test
- The travel table that job matching reads takes the same delays when it rebuilds on congested times
- The junction's readout, where the traffic overlay is on, gives its delay in the period shown
- Drawn cars keep their own light cycle. Nothing in the client's car motion reads the factor

## Out of scope

- A delay for each turn, which is issue 13
- Signal timing the player sets
- A junction that blocks the one behind it, which is issue 12's stand-in

## Done when

- [ ] Unit tests for the curve: no load, each point, between points, and past the last
- [ ] A sim test: of two equal routes through one signal each, the route whose signal has the busier cross road gets less of the traffic after a few game days
- [ ] A sim test: `assignedRoute` on state and on the client's copy gives the last pass's route after a landing changed the loads
- [ ] M5.6's test of a roundabout against the signals it replaced still holds, changed where it assumed 15 seconds flat
- [ ] The pass over the junctions on the 500,000 city, in the job's time against its window, and the last land tick against the 20 ms tick, in the pull request
- [ ] A migration test opens a save from before, and its next job routes on the flat delays
- [ ] The same hash with the worker fast, late and inline
- [ ] Replay fixtures with traffic are recorded again, and the pull request says which

## Notes

The factor feeds back: a busier junction costs more, traffic leaves it, it costs less. Issue 10's shrinking blend is what keeps that from swinging, which is why this comes after it.

The delay seconds by type are placeholders from the Highway Capacity Manual's levels of service. The curve can take its shape from the same tables: control delay against volume over capacity.
