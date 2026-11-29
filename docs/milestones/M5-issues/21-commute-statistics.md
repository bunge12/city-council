# M5-21: Commute in the statistics panel and the tools

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 15, 16.

## Goal

The player sees the average commute over time and why it moves demand. See "City statistics" under M3 and "Four demand bars" in the PRD.

## Scope

- The statistics panel gains an average commute line in `STAT_SERIES`, in minutes, from the history series issue 15 added, as the PRD's "average commute in M5" says
- The residential bar's tooltip names the `commute` part with its sign, and the industrial and commercial tooltips name `freightDelay`, in plain words like the other parts
- The hover readout over a factory gives its freight delay, from a figure the delta carries per workplace. A home's commute needs its pops, which the client does not hold, so the readout asks the sim worker for the home's average commute, as issue 25's queries do, and the protocol version goes up for it
- The time card or the statistics panel shows how long ago the last assignment landed, so a player who builds a bypass knows when to look

## Out of scope

- Any figure worked out in the client

## Done when

- [ ] Unit tests for the new series and the tooltip text
- [ ] A Playwright test congests a town's avenue, runs some game days and finds the average commute line rising and the tooltip's commute part
- [ ] Screenshots of the panel and the tooltips in the pull request
