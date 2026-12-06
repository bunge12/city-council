# M5.5-06: Water

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 04, 05.

## Goal

Water reads as water: darker where it is deep, clearer near the shore, with the sun glinting on it, moving at High, and running past bridge piers. See "The frame" and "Life" under "M5.5 Look" in the PRD.

## Scope

- A water material, ported from Slop New York: a tint by depth from the terrain's height under the water plane, a sun glint, and the sky's environment and issue 04's reflections
- Wave simulation at High on WebGPU, ported. A still surface with a small ripple at Balanced. Low keeps today's water, since the PRD's Low takes only the sky gradient, the haze, the palettes and the lot ground
- A lighter band where water meets the shore, and a wake round each bridge pier, at Balanced and High
- Everything that moves reads issue 01's clock

## Out of scope

- Any change to where water is. Terrain and the water plane are the sim's

## Done when

- [ ] `VISUAL_FEATURES` has the water material at Balanced and waves at High needing WebGPU
- [ ] The look lab's shore scene before and after at each preset on both backends
- [ ] With the test switch on, two frames a second apart are the same picture
- [ ] Frame figures at High on the 500,000 city, against `main`'s, in the pull request
