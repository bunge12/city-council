# M5.7-20: Switch traffic lights on and off

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 13.

## Goal

The player can take the traffic lights off a junction, or put them on one that has yield signs. Until now the road types alone decided. Artur asked for the switch on 29 December 2026, since the lights now cost time.

A switch alone would have one right answer. Lights cost 15 s and yield signs 5 s, and both grow with load by the same factor, so yield signs would always win. This issue gives yield signs a curve of their own. They are quicker than lights at a quiet junction and far slower at a busy one.

## Scope

- A `SetJunction` command names a junction and the control it should have, lights or yield signs. It is free and undo takes it back
- The switch works on ground junctions the road types make signals or priority. A highway merge, a roundabout and a junction off the ground refuse it, with the reason
- The choice is kept on the node in state and stays when a road there is upgraded. It goes when the node goes
- Everything that reads a junction's type follows the choice: the assignment job, the turn costs, the travel table, the drawn lights and signs, and how the drawn cars take turns
- `loadFactor` in `traffic.json` gets a curve for each junction type. Signals, merges and roundabouts keep today's. Yield signs pass signals at about 0.4 of capacity
- A switched junction shows its new delay at once, worked out from the traffic it carries now, so the player does not wait a game day to see the effect
- A tool in the road tray. Pointing at a junction says what it has and what each choice costs there, and a click switches it

## Out of scope

- Stop signs, signal timing, turn arrows and lights on a single approach
- A price for lights
- Lights at a merge or on a roundabout
- Switching many junctions at once

## Done when

- [x] Sim tests: the command, its refusals, undo, save and load, and a replay with the same hash
- [x] A sim test: at a quiet junction yield signs cost less than lights, and at a busy one they cost more
- [x] A sim test: traffic moves to another route when a busy junction on its route loses its lights
- [x] A save from the version before opens with every junction as it was
- [x] The lights and signs on the map change on the click
- [x] A Playwright walkthrough of the tool, with pictures
- [x] Balance runs before and after, since every busy yield junction in every city now costs more

## Notes

The curve comes from the Highway Capacity Manual's two-way stop formula and stays a placeholder for issue 18 to tune.
