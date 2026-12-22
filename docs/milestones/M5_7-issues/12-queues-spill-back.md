# M5.7-12: Queues that spill back

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 04, 11.

## Goal

A jam spreads onto the roads that feed a bottleneck, with no queue in state. It is kept only if it reads as a real jam on the scale cities. See "Traffic that settles and queues" under "M5.7" in the PRD.

## Scope

- In the job, after the blend and issue 11's factors, one pass for each period routed, so it lands with the figures: from each direction of a segment over capacity, walk back along the directions that drive into it and add delay to each, in proportion to the cars it sends and fading with distance
- How much delay a segment over capacity hands back, how fast it fades and how far the walk goes are in `traffic.json`, placeholders
- The added delay is kept apart from the BPR time, in state, so the overlay can show a road that is slow because of the road ahead and the readout can say why. `SNAPSHOT_VERSION` goes up, with a migration and a test
- The next day's routing reads the time with the added delay. The overlay's ratio stays volume over capacity, and a road with added delay gets a mark or a tint of its own. Propose which
- The walk goes in segment id order, adds in whole thousandths of a second and breaks ties by id. Where two bottlenecks feed back onto one segment the delays add, up to a cap
- The client's queues from issue 04 extend onto segments with added delay
- The check the PRD asks for: overlay pictures of the three scale cities with and without the pass, at the morning peak, on an artifact, and the average commute and the share of road over capacity for each. The project owner decides whether it stays

## Out of scope

- A real queue on every segment, which "Deeper traffic" prices at 10 times the job's work
- A queue that blocks a junction for the cross traffic
- Per-vehicle anything

## Done when

- [ ] A sim test: one street over capacity fed by two streets, one sending three times the cars of the other. Both gain delay, in that proportion, and a street two junctions back gains less
- [ ] A sim test: no segment over capacity, no delay added, and the hash is what it was without the pass
- [ ] The pass's time on the 500,000 city, in the job's time against its window, in the pull request
- [ ] The same hash with the worker fast, late and inline
- [ ] The artifact with the pictures and figures is linked on the pull request, and the pull request waits for the project owner's word
- [ ] If it is kept: replay fixtures recorded again, and the PRD says so. If it is not: the code is removed, not switched off, and the PRD says why

## Notes

This is a stand-in, cheap on purpose. It cannot empty a road behind a jam or hold cars out of a full one. Judge it on one question: does the overlay show a jam growing backwards from the right place.

Issues 13 and 18 wait for the project owner's decision here.

Delay handed back raises commute times with no extra car on any road. Issue 18 watches the residential bar for it.
