# M5.5-06: Water and reflections

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 04, 05.

## Goal

Water reads as water: darker where it is deep, clearer near the shore, with the sun glinting on it, moving at High, and running past bridge piers. At High, water and glass reflect the city. See "The frame" and "Life" under "M5.5 Look" in the PRD.

## Scope

- A water material, ported from Slop New York: a tint by depth from the terrain's height under the water plane, a sun glint, and the sky's environment from issue 05
- Screen space reflections, ported, as a pass of issue 04's pipeline, at High on WebGPU only. Water, glass and wet-looking surfaces read them through their roughness, so a matte wall reflects nothing, and where the screen has no data the sky's environment fills in. Their steps and range in the render config. Glass reads them once issue 11 lands
- Wave simulation at High on WebGPU, ported. A still surface with a small ripple at Balanced. Low keeps today's water, since the PRD's Low takes only the sky gradient, the haze, the palettes and the lot ground
- A lighter band where water meets the shore, and a wake round each bridge pier, at Balanced and High
- Everything that moves reads issue 01's clock

## Out of scope

- Planar reflections, and reflections at Balanced
- Any change to where water is. Terrain and the water plane are the sim's

## Done when

- [ ] `VISUAL_FEATURES` has the water material at Balanced, and waves and reflections at High needing WebGPU
- [ ] The look lab's shore and downtown scenes before and after at each preset on both backends, and at High on WebGL 2 with waves and reflections off
- [ ] With `frozenClock` on, two frames a second apart are the same picture
- [ ] Passes, render target memory and frame figures at High on the 500,000 city, against `main`'s, and the GPU timer's reading of the reflection pass on any GPU to hand, or a note that none was available
