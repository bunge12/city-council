# M5.6-13: The interchange tool

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 12.

## Goal

The player clicks where a highway meets another road and gets a whole interchange as a draft in plan mode, with its cost and the buildings it takes, to adjust and build. See "Interchange tool" under "M5.6" in the PRD.

## Scope

- A tool in the build bar beside the highway, locked until `highways` unlocks, with a key the keyboard help lists
- Hovering a point where a highway crosses or ends on another road shows the default template's outline from the generator. Hovering anywhere else shows nothing. Where no template fits, the cursor carries the generator's reason
- A click makes the draft: the generator's items, held in the client and named after the template. The plan panel shows the draft's cost, the buildings it takes and its grants line, as for any plan
- While the draft is open the tool shows what the player can adjust:
  - the template, among those that fit
  - a handle on each road for how far along it the ramps leave and land
  - a toggle on each ramp, for a half interchange or one beside water
- Changing one regenerates the draft's items from the generator. The cost follows
- A draft the sim would refuse, after an adjustment or because the roads changed, shows the refusal's reason on the item that failed, as plan mode does
- The draft is not in state while it is open. `AddPlanItems` already takes a list, but a stored draft would cost a `RemovePlanItems` and an `AddPlanItems` for every drag of a handle, each a log entry and an undo record against `undoSteps`, 50. So the draft is priced without being stored: `rehearsePlan` reads a plan's stored items today, and this issue gives it a form that takes items that are not stored, through the same `rehearsePlan` message
- "Keep as plan" and closing the tool store the draft as one `CreatePlan` that carries its items, a new field on the command, so a draft is one log entry. It is then an ordinary plan, which the plan tools edit and which no longer regenerates
- "Build" stores the draft the same way and builds all or the picked part through the plan's own build. One undo takes back what a plan's undo takes back
- Nothing about a template is stored in state. `PROTOCOL_VERSION` moves if the new field or the new form of the message moves it

## Out of scope

- The loop's side and under or over, which are issue 14 with the same-level T
- The "Make interchange" offer in the road tool, which is issue 14
- Gores and markings, which are issue 17
- Moving a built interchange. It is ordinary road

## Done when

- [ ] Unit tests for the tool's state: hover, draft, each adjustment regenerating the items, close
- [ ] Sim tests: `CreatePlan` with items makes the plan in one log entry, and a rehearsal of unstored items gives the price and the buildings that the same items give once stored
- [ ] A Playwright test credits the highway milestone, clicks a highway crossing a street on another level, reads the draft's cost with the sim paused, builds it, and finds the treasury down by that cost and a route from the street onto the highway over a ramp
- [ ] A Playwright test drops two ramps for a half diamond, moves a handle to clear a building and sees the count of buildings taken fall
- [ ] A Playwright test hovers a crossing at too sharp an angle and reads the reason
- [ ] The replay of the test's log in Node matches the page's state hash
- [ ] The generator on hover stays inside the tool's frame on the 500,000 resident city, measured in the pull request
- [ ] Browser evidence of the hover, the draft with its handles and the built diamond, published as an artifact and linked on the pull request

## Notes

The gain in the first version is placing the ramps right first time. A ramp on the wrong carriageway routes nothing the way the player meant, and by hand that mistake is easy to make and hard to see.

The tool's preview and handles are tool marks: they are drawn outside the tone mapping and pass M5.5-17's contrast check against road, grass and water.
