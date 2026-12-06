# M5.5-17: The loading screen, the city menu and the tool marks

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 07, 08, 16.

## Goal

The loading screen and the city menu match the new style, and every tool's cursor, preview and mark stands out against the new ground and light. See "The interface" under "M5.5 Look" in the PRD.

## Scope

- The loading screen (`loading-screen.ts`) in issue 16's style. It stays plain elements and not React, as #327 made it, so a stage shows before the next holds the thread
- The city menu (`CityMenu.tsx`) in the same style
- Tool cursors, previews and marks tuned against the new ground and light: the road preview and its snap marks, the zone preview, the plan layer's dashed outlines, the bulldozer's highlight, the guide lines, the route line and the map pins, with their colours and widths in the tools' and render config
- A contrast check: a unit test that each preview and mark colour stands apart from asphalt, sidewalk, grass, sand and water at each preset, by a figure in the config
- Previews and marks are not tone mapped or hazed, so they read the same at every preset

## Out of scope

- Any change to how a tool behaves

## Done when

- [ ] Unit tests for the contrast check
- [ ] The loading screen spec and the M0 to M5 walkthroughs pass
- [ ] Pictures of each tool's preview over a road, a lot, grass and water at each preset, before and after, on an artifact linked on the pull request
