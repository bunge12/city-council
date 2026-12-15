# M5.6-09: `BuildRoadPair` and `parallelPair`

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 01.

## Goal

One command builds two parallel roads from one centre line. With a one-way type they run opposite ways, so a one-way pair or a divided road is one log entry and one undo, and it cannot half succeed. See "Parallel road tool" under "M5.6" in the PRD. This and issue 10 replace #704.

## Scope

- **A pure function, `parallelPair`**, exported from the sim's entry file. It turns a centre line (a start, an end and an optional control point), a road type and a gap into two road payloads. The preview and the command both call it, so they always agree. It uses only add, subtract, multiply, divide and `Math.sqrt`, per rule 6
  - Straight: each end moves out along the line's normal by half the centre distance
  - Curved: each side is a quadratic whose ends sit on the normals at the centre line's ends and whose control point is where the two offset tangent lines cross. The ends and end directions are exact, and the middle drifts on a tight curve
  - The gap runs between the road edges, so it reads the type's width from its class
- **A command, `BuildRoadPair`.** It carries the centre line as `BuildRoad` does, a road type, the gap, which side runs forward, and a player id. Like `BuildRoadGrid`, it is one validation, one log entry and one undo record. It is refused whole if either road would be refused or the treasury cannot pay for both. Both roads go through the `BuildRoad` path, so splits, joins, bridges, levels, zoning and the buildings a road takes work as they do for one road
- **Directions.** Traffic keeps right. On a one-way type the road on the right of the drawn direction runs forward and the left one runs back, and the flag swaps them. A two-way type gives two two-way roads
- **The narrowest gap.** 2 m for every type, a floor in `roads.json`, and never so narrow that a road crossing the pair leaves a piece shorter than `minLength` between its two junctions. A smaller gap is refused with the reason
- **Ends on an existing road.** Each side ends where its own line meets that road, not where the centre's normal would put it, so a pair drawn at 60 degrees to a street meets it in two T junctions. A pair started at the two free ends of an earlier pair carries on from those nodes
- **Plans.** A pair in plan mode goes in as two road items, so nothing new is stored. `parallelPair` is what the client needs for that
- State keeps its shape and `SNAPSHOT_VERSION` stays. Check whether a new command type moves `PROTOCOL_VERSION`
- PRD: the command in the command list

## Out of scope

- The tool, its preview and its presets, which are issue 10
- Continuous mode, tapers, turning an existing road into a pair, and more than two roads
- Any change to traffic. A one-way pair routes as two one-ways already do

## Done when

- [ ] Unit tests for `parallelPair`: straight, curved, each of the four gaps for two classes, both sides swapped, and the gap at the middle of the tightest curve each built-in type allows, with how far it drifts pinned
- [ ] Tests for `BuildRoadPair`: it builds neither road when one side ends in water, is too steep, or is too tight on the inside of a curve. It costs the sum of both, makes one log entry, and one undo takes both back
- [ ] A test refuses the pair when the treasury covers one road and not two
- [ ] A test of a pair ending on a straight street at 90 and 60 degrees gives two T junctions and no stub
- [ ] A test of a street crossing a 2 m median pair: both one-ways split, and the piece between them passes `minLength`
- [ ] A test that a narrow median leaves no zoning cells between the roads, and that a 12 cell pair zones both sides of each road
- [ ] A pair over built ground takes and charges the buildings of both roads, and its undo is refused as for one road
- [ ] A replay fixture with a pair, a curved pair and an undo
- [ ] The bench times the step that applies the longest pair `BuildRoad` allows across the 30,000 segment city's streets, against the 20 ms tick

## Notes

A pair of one-way highways (issue 04) is a divided highway. This issue does not wait for issue 04: it works with every type the sim has, and issue 04's test of a divided highway can come with whichever lands second.

A street crossing a narrow pair passes two junctions and pays two delays, where a four-lane avenue costs one. The PRD leaves that until delay by turn lands.
