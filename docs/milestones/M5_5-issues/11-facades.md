# M5.5-11: Facades and shopfronts

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 05.

## Goal

Walls stop being flat window patterns. Glass towers have curtain walls with floor bands, masonry buildings have set-in windows with sills, and commercial ground floors have shopfronts, awnings and signs. See "The buildings" under "M5.5 Look" in the PRD.

## Scope

- Curtain wall and masonry facade shaders, ported from Slop New York, for the theme's `FACADE` kinds (`windows`, `curtain`, `bands`, `storefront`, `doors`), keeping each building's spacing and floor height from its generator
- Windows with depth from the shader: a frame, a recess, a sill, and glass that reads issue 06's reflections at High, once that lands
- Rooms behind the glass at High, ported: an interior from the shader, varied by a hash of the building and the window, never lit, since the sun is fixed and there is no night
- Shopfronts, awnings and signs on commercial and mixed ground floors, ported, with sign shapes and colours from a hash and a palette in `palettes.json`. The signs carry no words
- Facade shaders at Balanced, rooms at High. Low keeps today's window pattern
- Moved out of `lookSlice`: the slice's facade and shopfront now serve every building

## Out of scope

- House walls, which are issue 12. Cornices and balconies, which are issue 13
- The far models, which are issue 14

## Done when

- [ ] `VISUAL_FEATURES` has the facades and shopfronts at Balanced and rooms behind the glass at High
- [ ] Unit tests that every `FACADE` kind maps to a shader, and that a building gets the same signs twice
- [ ] The look lab's pictures before and after at each preset on both backends, with the downtown and mixed street scenes in particular
- [ ] The buildings baselines that moved, with the reason, and the Low one unchanged
- [ ] Frame figures in the street band on the 500,000 city at Balanced and High, and the time to the Balanced switch, against `main`'s

## Notes

If this grows past one session, land the facades first and the shopfronts in a second pull request under the same issue.
