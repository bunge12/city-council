# M5.5-19: More models where districts repeat most

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 12, 13.

## Goal

The districts that repeat most get more models, so a street of plexes or a block of towers stops looking like the same building over and over. Each type has 3 to 5 models today, and the single-family home 12. The thinnest spots are the ones a player sees in bulk: plexes in the suburbs (5), density 2 and 3 residential (9 and 10 across both types), and density 1 mixed (9 across three types). See "Art direction" under M2 and "The buildings" under "M5.5 Look" in the PRD.

## Scope

- New models in the theme's generators (`GENERATORS` in `theme/north-american/generators.ts`), from the kits that are there, in the new look from issues 12 and 13. Proposed counts:

| Type | Zone and density | Models now | Proposed |
| --- | --- | --- | --- |
| Plex | R1 | 5 | 8 |
| Townhomes | R2 | 4 | 7 |
| Apartments | R2 | 5 | 8 |
| Low tower | R3 | 5 | 8 |
| High tower | R3 | 5 | 8 |
| Corner walk-up, shop-top row, main street block | M1 | 3 each | 5 each |

- Each new model differs from its type's others in a way that reads from the street: its roof, height, setback, entrances, balconies or the way it meets the ground. A change of colour alone does not count, since the palettes already vary colour
- A kit gains a new option only where a new model needs it, and every option stays a plain field on the variant, as now

## Out of scope

- New building types. A type lives in the sim's `buildings.json`, and M5.5 changes nothing in the sim
- Every other type. If the look lab shows another type repeating, say so in the pull request and leave it for an issue of its own

## Done when

- [ ] Unit tests that every new model builds on each lot width its type grows on, stays inside its lot, and differs from the type's other models in its geometry
- [ ] The look lab's house street, mixed street and downtown scenes before and after at Balanced, and a district band view of each zone and density changed, on an artifact linked on the pull request
- [ ] The buildings baselines that moved, with the reason
- [ ] Draw calls and tab memory in the street and district bands on the 500,000 city at Low and Balanced, against `main`'s, and inside `frame-budgets.json`

## Notes

The sim picks each building's variant number from 0 to 255, and the theme takes it modulo the type's model count (`of` in `generators.ts`). Changing a count needs nothing from the sim and moves no replay hash. It does change which model a standing building draws, so buildings in saved cities of these types change shape on reload. Say so in the pull request.

Near the camera each model is one instanced mesh (`building-meshes.ts`), so every model in view is a draw call. The proposed counts add 25 models. Most streets show only a few types at once, but measure the street band on the 500,000 city before and after, and trim the counts if the draw calls pass the budget.

The far models (issue 14) are simplified from the full ones by `simplify`, so new models get theirs with no extra work.
