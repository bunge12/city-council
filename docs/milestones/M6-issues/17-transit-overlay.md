# M6-17: The transit overlay and readouts

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 06, 10.

## Goal

The player sees how many people ride each line and use each stop, and which lines are full.

## Scope

- A transit overlay, an entry in `OVERLAYS` with a key. Every running line is drawn along its path from state in its colour, as wide as the riders on each hop. Lines that share a road are drawn side by side
- Each stop shows a disc sized by the people boarding and leaving a day
- The period picker applies, as on the traffic overlay
- A click on a line opens the line panel on it. A click on a stop opens its readout: its lines, boardings and leavings by period, and the wait for each line
- The line panel gains, for each line, riders a day, its fullest hop's load against capacity, and a "Full" mark with the extra wait when crowding is over 1. The note under it says the wait is set by the busiest period
- The stop's hover readout gains its riders

## Out of scope

- Mode share, which is issue 19
- Where a line's riders come from and go to

## Done when

- [ ] Unit tests for the ribbon's width by riders and for lines side by side on one road
- [ ] An e2e test on a held clock reads a line's riders from the overlay and the panel and finds them equal to state's
- [ ] An e2e test takes buses off a line until the panel marks it full
- [ ] `overlay-colours.spec.ts` covers the overlay on both backends
- [ ] Browser evidence: the overlay, a stop's readout and a full line in the panel, on an artifact linked from the pull request

## Notes

One overlay shows at a time. Turning this one on puts the traffic overlay away, so the walkthrough reads the avenue's volume from state, not from colours, when it compares.
