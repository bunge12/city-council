# M5.5-14: Far models, construction sites and City Hall

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 11, 12, 13.

## Goal

Everything built that the earlier issues did not reach takes the new look: the simplified models in the district band and the blocks in the city band, the construction sites, and City Hall at each of its stages. Without this, a city would change look as the camera pulls back, and City Hall would stand in the old look in the new city. See "The buildings" under "M5.5 Look" in the PRD.

## Scope

- The simplified far models and the city band's flat blocks (M2-13) in the same materials and colours as the full models, so a building keeps its colour as the camera pulls back
- Construction sites (`construction.ts`) in the new look: a fenced site, scaffolding and a crane on taller buildings, in the new materials
- City Hall (`cityHall` in the theme's generators) at each of its stages in the new materials, with its own facade and roof parts
- Every preset: the far models follow each preset's materials, and Low stays as it is

## Out of scope

- Other landmarks, which arrive with M8 and later

## Done when

- [ ] The look lab's pictures before and after at each preset on both backends, with the district and city band cameras, a construction site and City Hall in particular
- [ ] A Playwright check pulls the camera from the street band to the city band over a downtown block and finds each building's mean colour within a set distance across the level of detail switches
- [ ] Draw calls, triangles and tab memory in each band on the 500,000 city, against `main`'s
