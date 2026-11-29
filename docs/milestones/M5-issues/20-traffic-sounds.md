# M5-20: Traffic, industry and city hum sounds

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 19.

## Goal

The city sounds like traffic and industry where they are on screen, and like a city from further out. See "Sound" in the PRD.

## Scope

- Three ambient layers, synthesised in code, beside M3's wind and construction:
  - traffic: in the street band, from the cars drawn in view, louder with their number and with congestion, and placed left or right by where they are on screen
  - industry: from factories in view, by their jobs filled
  - city hum: in the district band, scaled by how dense the view is, and faint in the city band beside the wind
- Pulling out blends traffic and industry into the hum, as the PRD says
- Each layer obeys the ambience volume and the mute, and counts toward the voice cap
- The sound test hook from M3-02 reports each layer's level, so a test can read them in a headless browser

## Out of scope

- Buses, trains and street life, which are M6 and M7
- Music and the final mix, which are M11

## Done when

- [ ] Unit tests for each layer's level from what is in view
- [ ] A Playwright test reads the hook and finds traffic over a busy avenue at street zoom, industry over factories and the hum in the district band, and finds them all at zero with ambience muted
- [ ] The audio thread's cost with every layer playing in the pull request

## Notes

Keep the layers cheap: one source per layer, with gain and pan following the view, not one sound per car.
