# M5.6-08: The build bar by width, and upgrades that take no lots

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 04, 05, 07.

## Goal

With eight built-in types and up to 32 of the player's own, the build bar groups roads by width, and the upgrade tool tells the player before the click whether an upgrade keeps the road's edge and every building, or widens it and takes them. See "Upgrades" under "Road widths and the road builder" in the PRD.

## Scope

- The build bar's road types in three groups, small, medium and large, each listing its built-in types and then the city's custom ones, every one with issue 07's picture of its cross-section. The keys the built-in types have keep working. Custom types have no keys
- The group holds as many types as a city can have without growing past the bar: it scrolls or opens a tray, as `RoadTray` does
- The upgrade tool offers the same groups. With a type picked, hovering a road shows one of three things:
  - the same class: "Takes no lots", the price, and no red marks
  - a wider class: issue 05's red lots, count, residents and price
  - a narrower class: the same red lots, count, residents and price, since narrowing takes the buildings too
- The plan cost panel says the same for an upgrade item
- A locked type shows its lock note in its group
- PRD: the build bar and the upgrade tool's wording

## Out of scope

- Any change to what an upgrade does. Issue 05 and the sim decide that
- Reordering or hiding types in the bar

## Done when

- [ ] Unit tests for the grouping, with no custom types, with 32, and with locked highway kinds
- [ ] A Playwright test, the builder's walkthrough from the PRD: build a two-lane road on 18 m from a custom type, zone both sides and let buildings grow, pick the avenue in the upgrade tool, read "Takes no lots", click with the sim paused, and find every building on the same ground and four lanes on the road
- [ ] A Playwright test hovers the same road with the large avenue picked, and again with a street picked, and sees the red lots and the count both times
- [ ] The keyboard help and every key for a road type still work
- [ ] Browser evidence published as an artifact and linked on the pull request

## Notes

Building two lanes on 18 m now and filling the other slots later is the cheap way to reserve a right of way, and the PRD names it. The "Takes no lots" line is what teaches it, so it should be plain to see.

The walkthrough test lets buildings grow, so it reads the building list after pausing and compares ids and ground, not a count taken while the sim runs.
