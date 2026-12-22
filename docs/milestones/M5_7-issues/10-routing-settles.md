# M5.7-10: Routing that settles

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 08.

## Goal

Two parallel roads stop taking turns being the fast one. The share of each pass blended in shrinks as a period's figures age, and a road change raises it again. See "Traffic that settles and queues" under "M5.7" in the PRD.

## Scope

- Measure first: on the three scale cities, how far a segment's load moves from one game day to the next, as a multiple of its capacity, at the peaks. The PRD has up to 1.3 on the 500,000 city. Put the figures in the pull request, before and after
- State gains an age for each period, the passes of that period blended since the blend last started again, and the tick it last started again. `SNAPSHOT_VERSION` goes up, with a migration that starts every age at zero and a test
- The blend share for a period's landing is `blendShare`, a half, while its age is under the hold, a number of passes in `traffic.json`. After the hold it shrinks a pass at a time, a third, a quarter, down to a floor in `traffic.json`
- A road change starts the age again for every period, so a new bypass takes most of its load in two or three game days, as M5's exit test asks. The proposal is any command that stamps a segment
- Nearly every road command arrives while a job is in flight. The blend is applied in the job, so the job's input carries each period's age as it was on the start tick. A landing whose job started at or before the last road change leaves the age at zero, so the first pass that sees the new road blends at the starting share
- Measure that proposal on a city that is being built: replay the M5 and M5.6 walkthrough logs and report the share of game days on which the blend was at its start. If the blend rarely leaves a half, raise it before choosing an age for each segment, which costs an array for each period
- The floor and the hold are in `traffic.json`, placeholders to tune in issue 18
- The age changes on a tick fixed when the job started, with the landing, so a late worker changes nothing
- The traffic panel's debug lines show each period's age and share

## Out of scope

- Loading half a day's trips and then the rest, which the PRD holds back
- Several passes in one job
- The overlay's average, which is issue 02 and stays whatever this does

## Done when

- [ ] A sim test on the commute town: with nothing changing, the load on its two near-equal routes moves less each game day, and after ten days by less than a tenth of capacity
- [ ] A sim test: a bypass built on day 10 carries most of its settled load by day 13
- [ ] A sim test: a road built between a job's start and its landing leaves the age at zero when that job lands, and the next job blends at the starting share
- [ ] On the 500,000 city, a segment's largest move from one day to the next, before and after, in the pull request
- [ ] A migration test opens a save from before with every age at zero
- [ ] The same session gives the same hash with the worker fast, late and inline
- [ ] M5's scenario tests and its walkthrough's steps 10 and 11 pass, changed where they assumed a half
- [ ] Replay fixtures with traffic are recorded again, and the pull request says which

## Notes

M5.md weighed a falling share and left it out: a growing city always changes, and a month in a new bypass would move 3% a day. Starting the age again on a road change is the answer to that. What it does not answer is a city that grows with no road change, where new buildings load old roads at the floor's pace. The floor is there for that, and issue 18 sets it.

This is the first of four issues that change `assign.ts` and every traffic figure. They go one at a time, in order.
