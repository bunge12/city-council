# M5.5-07: Roads, bridges and tunnel mouths

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 05.

## Goal

Roads look like streets: worn asphalt with faded paint, kerbs, and sidewalks lighter than the road, and M5's bridges, pillars, ramps and tunnel mouths in the same materials. See "The ground" under "M5.5 Look" in the PRD.

## Scope

- An asphalt material, ported from Slop New York: wear in the wheel tracks, cracks, patches and darker joints, from noise in the shader, never a texture file. Lane markings, arrows and crossings that fade by an amount from a hash of the segment, so streets vary without any state
- Kerbs with a face and a top, and sidewalks with joints, lighter than the road, ported. The existing rounded kerbs and tapers where roads meet (`roadKerbs`) keep their shapes and take the new material
- Bridges, elevated decks, pillars, ramps and tunnel portals (M5-09) in concrete and steel, with joints and stains, in the same set of materials
- Highways in the same asphalt, with their own paint
- At Balanced and High. Low keeps today's road colours
- Moved out of `lookSlice`: the slice's road surfaces now serve every road

## Out of scope

- Street trees, lamp posts and signals, which are issue 10
- Interchange gores and roundabout markings, which are M5.6

## Done when

- [ ] `VISUAL_FEATURES` has the road surfaces at Balanced
- [ ] The look lab's pictures before and after at each preset on both backends, with the downtown, house street and highway scenes in particular
- [ ] The roads baselines that moved, with the reason, and the Low ones unchanged
- [ ] Draw calls and triangles in each band on the 500,000 city, against `main`'s
- [ ] The time from the first frame to the Balanced switch on the 500,000 city, before and after

## Notes

Road meshes are merged by chunk, and the traffic overlay sets a colour per segment without rebuilding them (M5-18). The new material must keep that colour working.

The sim keeps a build order per segment (`segOrder`, M2-01), not a date, so it cannot say how worn a road is. Do not add state for the look: wear comes from a hash.

If this grows past one session, land the asphalt, kerbs and sidewalks first and the bridges, pillars and tunnel mouths in a second pull request under the same issue.
