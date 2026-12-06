# M5.5-03: Sky and haze

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 02.

## Goal

The flat sky becomes an atmosphere that also lights the city, and the far city fades into it with distance and height, so the district and city bands read as one place under one sky. Low takes the sky gradient and the haze, which cost almost nothing. See "The frame" and "What each preset shows" under "M5.5 Look" in the PRD.

## Scope

- An atmospheric sky, ported from Slop New York, for the fixed sun in `lighting.ts`
- At Balanced and High the sky lights the scene: an environment the materials read for their ambient and specular light, built once per preset switch since the sun does not move, in place of the sky and ground fill of `softAmbient`
- At Low, a sky gradient from the same colours, with no environment lighting
- Haze by distance from the camera and height above the ground, coloured from the sky toward the sun and away from it, on every material: terrain, water, roads, buildings at every level of detail, trees and cars. At every preset, with its distances and density in the render config
- The overlays stay readable: an overlay's colours are hazed less, by a share in the render config
- Moved out of `lookSlice`: the slice's sky now serves every scene
- A credits section in the README for Slop New York, and the MIT notice in each ported file

## Out of scope

- Tone mapping, which is issue 04. Until it lands, keep the sky's light in range for the current output
- Clouds, which are issue 15. Volumetric light

## Done when

- [ ] `VISUAL_FEATURES` has the sky gradient and haze at Low, and sky lighting at Balanced
- [ ] Unit tests for the sky's colours from the sun's direction, and for the haze at a few distances and heights
- [ ] The look lab's pictures before and after at each preset on both backends, the district and city band cameras among them
- [ ] The zoning, land value and traffic overlays in the city band with haze on, in the evidence
- [ ] Frame figures at Low in each band on the 500,000 city, against `main`'s, and the time from the first frame to the Balanced switch, before and after
- [ ] The roads, cells and buildings baselines that moved, with the reason, in the pull request

## Notes

Say in the pull request how large the environment is and when it is built. It is never drawn per frame.
