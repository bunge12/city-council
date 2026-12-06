# M5.5-12: House and industrial materials, and wider palettes

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 05, 09.

## Goal

Houses look built of siding, brick and shingles, factories of metal cladding with roller doors, and commercial, industrial and office districts stop reading as one grey mass. The palettes cost no frame time, so Low takes them. See "The buildings" under "M5.5 Look" in the PRD.

## Scope

- House materials for houses, plexes and rows: siding with its lap lines, brick, stucco, shingled and metal roofs, garage doors, porches and steps, chosen per building by a hash and the variant, in the theme's generators and `palettes.json`
- Industrial materials for sheds and tanks: ribbed metal cladding, roller doors, loading docks, and tanks in painted steel
- Wider tint palettes for commercial, industrial and office walls: brick reds, sandstone, cream, and dark green and blue glass, in `palettes.json`
- The palettes at every preset. The materials at Balanced and High
- Moved out of `lookSlice`: the slice's house walls and roof now serve every house

## Out of scope

- Lot ground and yards, which are issue 09. Smoke, which is issue 15

## Done when

- [ ] `VISUAL_FEATURES` has the wider palettes at Low, and the house and industrial materials at Balanced
- [ ] Unit tests that every building type has walls and a roof from its palette, and that the same building gets the same materials twice
- [ ] The look lab's pictures before and after at each preset on both backends, with the house street and factory yard in particular
- [ ] The buildings baselines that moved, with the reason. The Low baseline moves only for the palettes
