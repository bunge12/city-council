// Cities saved with two highways meeting at one level, which M5.6-14 (#825)
// no longer lets a command build: they stand only in saves from before the
// rule. The sim's tests make them with the rule turned off for the build
// (packages/sim/test/same-level-rule.ts), then `serialize` and gzip:
//
// - same-level-crossing.bin.gz: createBareState(2026) past the highways
//   milestone, a highway from (4200, 4500) to (4400, 4500) and one from
//   (4300, 4400) to (4300, 4600), crossing at (4300, 4500).
// - same-level-t.bin.gz: createState(2026) past the highways milestone, a
//   highway from (4600, 1500) to (6400, 1500) and one ending on it from
//   (5500, 1500) to (5500, 2400).
//
// Both are funded and paused.

import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { deserialize, type SimState } from "@city-council/sim";

function load(name: string): SimState {
  return deserialize(new Uint8Array(gunzipSync(readFileSync(new URL(`./fixtures/${name}.bin.gz`, import.meta.url))))).state;
}

/** Two highways crossing at (4300, 4500) on seed 2026's bare map. */
export const sameLevelCrossing = (): SimState => load("same-level-crossing");

/** A highway ending at (5500, 1500) on one running east to west, on seed 2026's city. */
export const sameLevelT = (): SimState => load("same-level-t");
