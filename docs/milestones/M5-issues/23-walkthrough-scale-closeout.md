# M5-23: M5 walkthrough, scale checkpoints and close-out

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: all other M5 issues.

## Goal

The M5 exit test runs automatically, the three scale cities hold up with traffic on them, and the milestone is closed.

## Scope

- One Playwright walkthrough that performs the sixteen exit test steps in M5.md, on the WebGPU path where the CI browser supports it and on `?webgl`
- Screenshots from the walkthrough saved as CI artifacts and published as browser evidence on the pull request
- The scale checkpoints, on the cities of 50,000, 200,000 and 500,000 residents with M4's money in them, with the highways and interchanges issue 14 gave them. On each, measure and record: the assignment job's input size, copy time and worker time by period, against the time between its start and land ticks at 4x, and any wait on the land tick; the step's time on the tick a job lands; `previewPlan` on a plan of 200 items; the traffic overlay's first and later draws; the segment breakdown's time; car counts and frame time at street level; the size of a game day's deltas with volumes in them, snapshot size, autosave time, tab memory against the 500 MB budget, the time to open each city against the 30 s target, and frame time in each zoom band at Low and at Balanced
- The assignment worker's CPU time per game hour on each city, for the hosting budget (PRD, "Hosting")
- A save and resume test: run a scripted session with a plan drawn and partly built, a reserved corridor, a highway with ramps, and several assignments straight through, and separately save and reload half way, between a job's start and land ticks, and during a travel table rebuild. The final hashes must match
- The soak run passes with traffic on the city
- Update the PRD with every decision M5 made, and tick the M5 row in the roadmap
- Update the README's "Where it stands"

## Out of scope

- Further tuning, beyond what issue 22 did
- Transit, which is M6

## Done when

- [ ] The walkthrough passes in CI on the pull request and against the deployed page
- [ ] The three scenario tests the exit test names pass
- [ ] Every measurement is recorded in the pull request and under "M5 exit numbers" in the PRD, and anything over budget has an issue
- [ ] The save and resume hashes match
- [ ] The M5 row in the PRD roadmap is ticked and `docs/milestones/M5.5.md` is opened as the next task

## Notes

Several exit steps wait on the sim: a building growing in a plan's path in step 3, the reserved corridor in step 4, an assignment landing in steps 8 to 11. Start those from city files built in Node that are a game day short of the event, as the M3 and M4 walkthroughs do, and run at 4x. Everything the step itself checks still goes through the page's own tools.

Step 13 reads sounds from the test hook M3-02 added. A headless browser plays nothing.

An assignment lands once a game day whatever the test is doing. A step that reads a figure twice and expects it unchanged pauses the sim first (CLAUDE.md).
