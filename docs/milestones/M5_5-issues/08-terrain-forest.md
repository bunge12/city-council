# M5.5-08: Terrain cover and trees

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 05.

## Goal

Open ground reads as land, with meadow, scrub, rock on slopes and sand at the shore, and the city has one tree model with a real canopy, for forests now and for yards and streets in issues 09 and 10. See "The ground" under "M5.5 Look" in the PRD.

## Scope

- The terrain material picks its cover from height, slope and distance to water: sand near the shore, meadow on flat ground, scrub on gentler slopes and rock on steep ones, blended at the edges, from noise in the shader and the terrain's own data
- Grass tufts near the camera (`grass`) take the meadow's colours
- Trees with real canopies, ported from Slop New York, that read as a mass of leaves rather than a solid, in a few species and sizes: the one tree model for forest, yard and street trees
- Forest trees drawn with it in the street and district bands, placed as `decor.ts` places them now
- The cover's thresholds and colours in the render config
- At Balanced and High. Low keeps today's terrain colours

## Out of scope

- Lots and yard trees, which are issue 09. Placing street trees, which is issue 10
- Any change to the terrain itself, which is the sim's

## Done when

- [ ] `VISUAL_FEATURES` has the ground cover at Balanced
- [ ] Unit tests for the cover's choice from height, slope and distance to water
- [ ] The look lab's pictures before and after at each preset on both backends, with the shore and the city band in particular
- [ ] Draw calls and triangles in each band on the 500,000 city, against `main`'s

## Notes

Tree placement is a pure function of the seed (`decor.ts`), so every player sees the same forest. Keep it that way.
