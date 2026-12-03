# M5-26: The highway ramp road type

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 07.

## Goal

On- and off-ramps get a road type of their own. It has one lane, runs one way, is narrow, is priced by the lane, and may join a highway along its length. Until now a ramp off a highway had to be a highway. Each ramp of an interchange was then a 30 m, six-lane, two-way road at the highway's price, with six times the capacity of a real ramp. See "Overpasses, underpasses and tunnels" under M5 in the PRD.

## Scope

- A fifth road type in `roads.json`, `highwayRamp`, named "Highway ramp". It goes at the end of the list so the other four keep their ids. One lane, one way, 8 m wide for a 3.6 m lane and its shoulders, 60 km/h, not zonable. Each number has a source or a placeholder flag, as the other types have
  - Capacity per lane comes from the Highway Capacity Manual's single-lane ramp roadway, 2,000 passenger cars an hour at a free-flow speed of 30 to 40 mph. Taking off heavy vehicles the way the highway's figure does gives about 1,900, rounded down to 1,800 for merges
  - Build cost is the highway's price per lane, $3,000 a lane-metre, from the same source. Demolition is the same $30 a square metre over its width. The bridge multiplier comes from the Arkansas DOT deck price over a deck 2 m wider than the road
  - The grade is the street's, 0.16, and the curve radius is the street's, 12 m. A ramp to elevated level 1 is then 47 m long and a loop fits. Design standards let a ramp be steeper and tighter than the road it serves
- The ramp unlocks with the highway at the Small city milestone. Before then every road command refuses it with the same lock note
- The highway rule changes. A junction where two or more highway segments meet may hold highway ramps and no other road. A ramp may leave or join a highway anywhere along it, and a street, avenue or one-way still may not. `BuildRoad`, `UpgradeRoad` and `Undo` all count by this rule. The refusal's reason names the ramp type
- A ramp may end on a highway but not cross one at grade. `BuildRoad` refuses a ramp that would pass through a junction a highway passes through, and a highway that would pass through a ramp's length. One ramp drawn across a highway on the ground would otherwise split it at a merge, a cheaper crossing than any junction
- Any road whose two ends differ in level is still a ramp, of whatever type it is drawn with. The new type is what a player draws for on- and off-ramps, at a level change or on the ground
- `traffic.json` puts the highway ramp in `mergeTypes` and `priorityTypes`. Where it meets a highway the junction is a merge. Where it lands on a street or one-way the junction is priority, with yield signs. Where it lands on an avenue the junction has signals
- The ramp stays out of the traffic zones' `joinRoadTypes`, so no trip starts on one
- The road tool, the upgrade tool and the plan cost panel offer it beside the highway, locked until the highway is. One key selects it, and the keyboard help lists it
- The renderer draws it in the highway's colour in the city band, with its own surface colour and a lamp on one side
- `diamondInterchange` in the sim's tests builds its four ramps with the new type, each one running one way in the direction its traffic goes. Two ramps and a street may now share a node, so both ramps on one side of the highway land at one junction on the street
- State keeps its shape and `SNAPSHOT_VERSION` stays. A type's index is its id in saves, and the new type is appended

## Out of scope

- Prefabricated interchanges. A player still builds an interchange from ramps and overpasses by hand
- Lanes that join or end along a highway, weaving and merge capacity. Issue 24 set one delay per junction type, and that stays
- Raising and lowering a road in the tool, which is issue 08. Until it lands a player can draw a highway ramp on the ground, and afterwards a ramp with a level change

## Done when

- [ ] A test builds a highway ramp from the ground to elevated level 1 and finds it 47 m long and one way from its start
- [ ] Tests let a highway ramp join a highway along its length, on the ground and at a level, and still refuse a street, avenue and one-way there, through `BuildRoad`, `UpgradeRoad` and `Undo`
- [ ] A test refuses a ramp across a highway at grade and a highway across a ramp, and builds the ramp raised over it
- [ ] A test finds a ramp refused before the highway milestone and built after it
- [ ] Tests give the junction types: a ramp joining a highway is a merge, a ramp on a street is priority, a ramp on an avenue is signals
- [ ] A test prices a highway ramp at the highway's price per lane-metre, raised and on the ground
- [ ] `diamondInterchange` builds with highway ramps and the `ramps.json` replay fixture is recorded again. Every other fixture moves only with the balance stamp
- [ ] A Playwright test credits the highway milestone, picks the ramp in the road tool and builds one off a highway
- [ ] A screenshot in the pull request of a ramp leaving a highway and one landing on a street

## Notes

The routing graph has one node where a ramp meets a highway, with no carriageways. An off-ramp and an on-ramp ending at the same node let a car pass from one to the other, paying two merge delays. The diamond already allowed this with highway ramps. Stopping it needs direction-aware turns at a node, which v1 doesn't model, so I'm leaving it. M5-32 (#580) stopped it later.
