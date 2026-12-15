# M5.6-03: Roads drawn from slots

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 01.

## Goal

The renderer draws a road from its row of slots, so any valid row looks right without a line of code for its type: lanes, sidewalks, shoulders, medians, parking and verges. See "What it costs" under "Road widths and the road builder" in the PRD.

## Scope

- Road surfaces, kerbs, sidewalks and markings built from the slots, in M5.5's materials (M5.5-07): asphalt under lanes, shoulders and parking, a sidewalk with its kerb, a raised or painted median, a verge of grass
- Markings from the slots: a centre line where the directions meet, lane lines between lanes of one direction, an edge line beside a shoulder, bay marks on a parking lane, and one-way arrows on a type whose lanes all run one way
- A lane draws 3 m wide on every road, a highway's included
- Parking slots give M5.5's kerbside parked cars their place (M5.5-10): cars park in a parking slot where a road has one, and nowhere on a road without one. Street trees stand in a verge where there is one
- Lamp posts, hydrants and signals keep to the sidewalk, or to the shoulder's edge on a road with none
- Junction surfaces, rounded kerbs and tapers (`roadKerbs`) take their widths from the class
- Bridges, elevated decks, pillars and tunnel mouths carry the same row
- Low keeps its flat road colours, at the new widths
- The district and city bands draw a road by its kind and class, not its slots: a road of the medium or large class as an avenue line, a highway as a highway line
- The road preview, the plan layer and the traffic overlay read the class for width and the slots for lanes
- The look lab's pictures at every preset on both backends, before and after, published for the project owner to approve again

## Out of scope

- The builder panel and its cross-section drawing, which is issue 07
- Gores, roundabout islands and yield markings, which are issue 17
- Trees in a median. A median is paint or a kerbed strip

## Done when

- [ ] Unit tests build the strips of a row: each slot kind, both halves of a half slot, a one-way, a road with a median, and a row no built-in has
- [ ] Unit tests for where parked cars and street trees stand on a row with and without parking and verge
- [ ] The roads baselines that moved, with old and new pictures and the reason
- [ ] The look lab before and after at each preset on both backends, and the project owner's approval on the artifact
- [ ] Draw calls and triangles in each band on the 500,000 city against `main`'s, inside `frame-budgets.json`
- [ ] The time from the first frame to the Balanced switch on the 500,000 city, before and after
- [ ] Browser evidence published as an artifact and linked on the pull request

## Notes

Road meshes are merged by chunk, and the traffic overlay sets a colour per segment without rebuilding them (M5-18). Keep both. A strip per slot per segment must not become a draw call per slot.

A street loses its kerbside parked cars here unless its row has parking, and the built-in street's has none: sidewalk, lane, lane, sidewalk. That is the PRD's row. Say so in the pull request, with a picture, so the project owner sees it before approving.

If this grows past one session, land the surfaces and markings first, and the parking, verges, props and bridges in a second pull request under the same issue.
