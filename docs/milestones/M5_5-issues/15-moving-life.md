# M5.5-15: Clouds, smoke and swaying trees

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 03, 05, 08, 10, 12, 13.

## Goal

The city stops looking frozen: clouds drift with their shadows crossing the map, smoke and steam rise from factories, and trees sway near the camera. See "Life" under "M5.5 Look" in the PRD.

## Scope

- Clouds in the sky from issue 03, drifting on a fixed wind, and their shadows on the ground, buildings and water as a moving pattern the materials read, in every band
- Smoke from industrial stacks and steam from rooftop units (storage tanks give off nothing, #778), as a few soft particles per source in the street and district bands, from the sources issue 12's industrial models and issue 13's roof kits name
- Trees that sway in the street band: street, yard and forest trees, a bend from the wind in the vertex shader
- Everything reads issue 01's clock, so all of it stands still with `frozenClock` on
- Clouds and their shadows at Balanced, smoke and steam at Balanced in the street and district bands, swaying trees at High, with counts and ranges in the render config

## Out of scope

- Weather, rain and seasons
- Any link between smoke and the sim's pollution, which is M8

## Done when

- [ ] `VISUAL_FEATURES` has clouds and smoke at Balanced and swaying trees at High
- [ ] With `frozenClock` on, two frames a second apart are the same picture in every look lab scene
- [ ] With it off, two frames a second apart differ where clouds, smoke or trees are in view
- [ ] The look lab's pictures before and after at each preset on both backends
- [ ] Frame figures in each band on the 500,000 city at Balanced and High, against `main`'s
