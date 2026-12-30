# M6-19: Mode share in the statistics panel

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 11.

## Goal

The statistics panel graphs how the city travels. See "City statistics" in the PRD.

## Scope

- A mode share graph in the statistics panel: the share of the day's trips by car, bus, bike and on foot over time, from the series issues 07, 09 and 11 write
- Today's figures beside it: trips by each mode, and bus riders a day
- The top bar's traffic figure, where it has one, is unchanged
- A traffic zone's shares by mode in the debug panel, for tuning

## Out of scope

- Shares by district, which is M9
- Shares by wealth band in the panel

## Done when

- [ ] `statistics.spec.ts` reads the four series and finds they add up to all trips
- [ ] A city saved before M6 shows the graph from its first landing on, with nothing before it
- [ ] `statistics-scale.spec.ts` holds its time with the new series
- [ ] Browser evidence: the graph on a town before and after a bus line, on an artifact linked from the pull request

## Notes

Use the palette the mode colours have elsewhere: the transit overlay, the cycling overlay and this graph should agree.
