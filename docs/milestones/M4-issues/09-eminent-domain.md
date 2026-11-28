# M4-09: Eminent domain

Milestone: M4 Economy. Spec: [M4.md](../M4.md). Depends on: 03.

## Goal

Clearing an occupied building means paying its owner and its people, and the price is known before the click. See "Eminent domain" and "Removing things" in the PRD.

## Scope

- A function gives a building's compensation: for an occupied building, its value from issue 01, plus the relocation payment per resident or job displaced, plus the premium; for a vacant or abandoned one, the demolition cost only
- `BulldozeBuilding` charges it to the compensation line. So do `BulldozeRoad`, and `BuildRoad` and `UpgradeRoad` when they take buildings with them. **Decided in review:** `BuildRoadGrid` never demolishes and is refused when its streets would cover a building's ground, and an undo of a road change that took buildings is refused (PRD, "Grids" and "Undo")
- The plan functions return the compensation and its parts, so the bulldozer's tag and the road tool give the same number the command charges. For roads that is the state-level preview from issue 03, over the buildings `roadClears` finds. The overdraft check from issue 03 counts it
- A road command's compensation is charged on the tick it applies, from that same rehearsal, though its buildings go only when the cells settle, a few ticks later on a big change. The price shown is then the price charged. **Changed in the M4 review (#456):** the buildings it paid for go on the command's tick too, since a road removed before the cells settled, which a paused game never does, left them standing and paid for. Record what the rehearsal costs inside `validate` for a grid at its cap
- A bulldoze drag over more than `bulldozeMaxBuildings` (1,000) goes as several commands, one a step. Pops moved by the first part can land in buildings of the next, so each part's charge equals its own plan, and the drag's total can drift from the tag. The tag says so for a split drag. Since the M4 review (#456) a split drag whose total the treasury cannot pay sends nothing, since each part alone could apply and the drag would stop part way. That is the client's check at release; spending between the parts can still stop one, and holding the parts together in the sim is open
- Rezoning charges nothing, and redevelopment by an owner charges nothing
- An expropriation record in state for each building removed this way with people in it: the tick, the lot's centre, the people displaced and the player. Records older than a game year are dropped. The list is capped, with the cap in `economy.json`
- `SNAPSHOT_VERSION` goes up, with a migration that gives an older city an empty list, and a test

## Out of scope

- The satisfaction hit, which is issue 10
- The tag's new lines in the client, which are issue 16
- City-owned buildings, which issue 13 adds with demolition only

## Done when

- [ ] Unit tests price an occupied house, an occupied tower, a vacant shop and an abandoned factory
- [ ] A test bulldozes a road with buildings on it and finds the treasury moved by the road's cost plus every building's compensation
- [ ] A test finds the plan's price equal to the charge for every command that removes buildings
- [ ] A test steps a game year past a record and finds it dropped
- [ ] `BulldozeBuilding` at its cap of 1,000 over occupied buildings, with the step's time on the scale cities in the pull request
- [ ] A replay gives the same state hash

## Notes

The pops in a cleared building are displaced as M3-12 already does. This issue only puts a price on it.

A tower downtown costs many times a house at the edge, because value follows land value and floor space. Record the two prices on the scale city in the pull request.
