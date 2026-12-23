# M5.7-17: Readouts and the trade panel

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 06, 14.

## Goal

The player can read the chain: where a building's supply comes from, and what the city makes, uses, imports and exports in a day. See "What the player sees" under "M5.7" in the PRD.

## Scope

- A factory's readout says where its raw materials come from, local or imported, with the share imported, and what the imports took off its output. In a city with no road outside it says what share of its need is unmet
- A shop's readout says the same for goods
- A plant's readout says where its raw materials go: to the city's factories, or exported
- The figures are the building's traffic zone's, from the last landing. The readout says "this area" where a zone's figure stands in for a building's
- A trade panel gives a day's raw materials and goods in one table: made, used, imported and exported, in truck loads, with the share imported of each
- The panel opens from the Stats group in the top bar and from a link in the three readouts
- The statistics panel draws the two series issue 06 put in state: the share of raw materials and of goods imported
- A city whose road reaches no outside connection says so in the panel, in place of zeros
- The traffic overlay already counts freight, so inbound freight shows on the highway stubs with no change here. Check it

## Out of scope

- An overlay of supply by zone
- Any control over trade

## Done when

- [ ] Unit tests for the readout's lines and the panel's table from hand-built figures, a city with no landing yet included
- [ ] A Playwright test opens the panel on a town with no industry and reads all goods imported, then on a town that exports
- [ ] A Playwright test reads a factory's and a shop's readout
- [ ] The panel and the readouts hold their figures steady with the game running: a step that reads one twice pauses the sim or holds the clock
- [ ] The panel follows the panel style and passes the keyboard and contrast checks the other panels pass
- [ ] Browser evidence of the panel and the three readouts, published as an artifact and linked on the pull request

## Notes

A truck load is the unit throughout. Do not show dollars in the trade panel. Money is in the budget panel and the tax readout.
