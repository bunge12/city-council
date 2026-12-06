# M5.5-16: A type scale, an icon set and one panel style

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 02, 03.

## Goal

The bars, panels, readouts, overlay legends and build bar share one type scale, one icon set and one panel style that sit well over the new city. See "The interface" under "M5.5 Look" in the PRD.

## Scope

- A type scale of a few sizes and weights, as CSS custom properties in `ui.css`, and every font size in the client's CSS on it
- A lint check, `scripts/check-type-scale.mjs` run by `pnpm lint`, that fails on a font size off the scale
- An icon set as SVG in code: an open-licensed set such as Lucide (ISC), credited in the README, for the general icons, and the game's own icons for zones, road types, overlays and tools drawn in the same stroke. No image file ships
- One panel style: background, border, radius, shadow, spacing and headings, as custom properties, used by every panel and readout: the top bar, the budget, statistics, plan, traffic, car and building panels, the readouts and the debug panel
- The overlay legends (`ZoneLegend`, the land value, budget and traffic legends) and the build bar (`BuildBar`, `OverlayBar`) in that style, with icons in place of text where a tooltip names the button
- Contrast: text and icons readable over the bright sky and over the city at every preset, checked by a unit test on the style's colours against the sky's colours from issue 03 and the ground's from the render config. Issue 17 runs the check again once the new ground exists

## Out of scope

- The loading screen and the city menu, which are issue 17
- Any change to what a panel shows or does

## Done when

- [ ] `pnpm lint` fails on a font size off the scale, and its rule is proved to fire, as the other lint rules are (`scripts/check-lint-rules.mjs`)
- [ ] Unit tests for the style's contrast ratios against the sky and ground colours at each preset
- [ ] Every walkthrough that clicks a panel or a button still passes, with any selector a restyle changed updated, and nothing else
- [ ] Pictures of the top bar, the build bar, each panel and each legend before and after, on an artifact linked on the pull request

## Notes

The walkthroughs find buttons by their names and roles. An icon button keeps its accessible name, so the tests and a screen reader still find it.

The icon set is a proposal in M5_5.md. If the project owner wants the icons drawn here instead, that is the only change.
