# M5.5-05: Physically based materials and cascaded shadows

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 03, 04.

## Goal

Every surface at Balanced and High is lit as a physically based material, under a warm sun and the sky's light tuned together, and the sun's shadows reach further without crawling. After this the ground and building issues only set their surfaces. See "The frame" under "M5.5 Look" in the PRD.

## Scope

- Physically based materials in place of Lambert at Balanced and High, for terrain, water, roads, buildings at every level of detail, trees, props and cars. Low keeps today's materials and light
- Each of the theme's surfaces (`SURFACE` in `theme/model.ts`: wall, roof, trim, glass, paving, leaves, bark) gets a roughness and a metalness in `palettes.json`, so a generator's surfaces map to materials with no per-building code
- The sky lights the scene: an environment from issue 03's sky that the materials read for their ambient and specular light, built once per preset switch since the sun does not move, in place of the sky and ground fill of `softAmbient`
- The sun's colour and strength and the sky light's, tuned together under issue 04's tone mapping, in the render config
- Cascaded shadow maps for the fixed sun: two cascades at Balanced and three at High, with their ranges and sizes in the render config in place of `SHADOWS.near` and `SHADOWS.far`. Each cascade snapped to its texel grid, so shadows do not crawl when the camera pans
- Every caster and receiver that casts or takes shadows today does so in each cascade, and buildings take shadows on their walls, not only on the ground
- Moved out of `lookSlice`: the slice's sky light, materials and shadows now serve every scene

## Out of scope

- Detail inside a surface, such as facades, asphalt wear or roof gravel, which the ground and building issues add
- Shadows at Low. Cloud shadows, which are issue 15

## Done when

- [ ] `VISUAL_FEATURES` has sky lighting, the materials and `sunShadows` at Balanced, and `longShadows` at High, now cascaded
- [ ] Unit tests that every surface has a material with its figures in range, and for the cascades' ranges and texel snap
- [ ] A Playwright check pans the camera a few metres at street level and finds the shadow edges in place, within a pixel, on two frames
- [ ] The look lab's pictures before and after at each preset on both backends, and Low's unchanged
- [ ] Draw calls and triangles at Balanced and High in each band on the 500,000 city, against `main`'s, since every cascade draws its casters again
- [ ] The time from the first frame to the Balanced switch on the 500,000 city, before and after

## Notes

Say in the pull request how large the sky's environment is and when it is built. It is never drawn per frame.

Buildings are instanced, with their colour from a tint per instance (`building-tint.ts`). The materials must keep that: one material per surface kind, never one per building.

If this grows past one session, land the materials first and the cascades in a second pull request under the same issue.
