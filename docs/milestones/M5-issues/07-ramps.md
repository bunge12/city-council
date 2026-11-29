# M5-07: Ramps

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 06.

## Goal

A road can change level along its length, and the sim shapes the ramp to its type's slope limit. A ramp is what joins a highway to the street below. See "Levels and grade separation" under M1 and "Overpasses, underpasses and tunnels" under M5 in the PRD.

## Scope

- `BuildRoad` takes a level at each end. Where they differ, the road is a ramp, or a stretch at one level and a ramp to the other: the sim works out how long the ramp must be for the height between the two levels at the type's `maxSlope`, and places a node where the ramp starts or lands if the road is longer than that
- A road too short for the ramp it needs is refused with the shortest length that would do
- Height along a ramp follows its length, not the curve's parameter, replacing M1's placeholder in `heightAlong`. Only the operations rule 6 allows
- The crossing rule from M1 checks a ramp's height where it meets another road, so a ramp may pass under or over a road once it has the clearance and is refused where it has not
- A ramp's ends join roads at their level: the lower end on the ground, or a bridge's bank, joins ground roads, and the upper end joins roads at that level
- A ramp is a segment of the type it is drawn with. One that joins a highway along its length must be a highway segment, as issue 06 says, so the ramps of an interchange are highway segments that land on the street below, where the junction delay of issue 24 applies
- A road whose two ends are at different levels is a ramp whatever its length, so the ramp rules above apply to any such road and there is no way round them
- A ramp gets no zoning cells and bounds no block, as M1 already holds for segments that are not at ground at both ends
- A ramp's price is the raised or buried price for the share of its length above or below ground, from issue 06
- `planRoad` gives the ramp's start, landing and height profile so the tool can preview it. `SNAPSHOT_VERSION` stays: `segLevelA` and `segLevelB` have been in saves since version 6, as M1 intended

## Out of scope

- The control and the preview in the tool, which are issue 08
- Bridges, whose ramps down to their bank nodes stay as M1 built them

## Done when

- [ ] Unit tests build a ramp from the ground to each elevated level and to a tunnel, and find its length and height profile right for each road type's `maxSlope`
- [ ] A test refuses a road too short for its ramp and names the shortest length
- [ ] A test builds a highway overpass with a ramp down to a street on each side, and finds the street joined to the ramps' lower ends and not to the overpass
- [ ] A test finds a ramp refused where it meets a road without clearance
- [ ] A bench of planning a road with two ramps across 20 streets on the 30,000 segment city, recorded in the pull request
- [ ] A replay gives the same state hash

## Notes

An interchange is built from ramps and overpasses by hand. Build the scale test of this issue as a small diamond interchange in a test helper, so the walkthrough and the balance cities can reuse it.
