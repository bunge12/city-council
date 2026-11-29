// Timing for building every traffic zone's joins (M5-10) on the M1 scale
// city, 30,000 segments, and on the scale town grown on it, which has the
// buildings that weight the joins. Run with `pnpm bench`, kept out of `pnpm
// test`. Vitest does the timing; nothing here reads the clock (CLAUDE.md
// rule 3).
//
// The joins are built from state each time they are asked for, once a game
// day by the assignment job (#477), in its work off the step (#475), so this
// is part of that job's cost.

import { expect, test } from "vitest";
import { collect, hold } from "./budget";
import { prepareDerived } from "../src/index";
import { TRAFFIC_ZONES, buildTrafficZones } from "../src/traffic/zones";
import { loadScaleCity, loadScaleTown } from "./scale-fixture";

const round = (v: number): number => Math.round(v * 1000) / 1000;

test("traffic zone joins on the scale city and the scale town", async ({ bench, annotate }) => {
  const city = loadScaleCity().state;
  const town = loadScaleTown().city.state;
  // What a host keeps current, so the build pays only for itself.
  prepareDerived(city);
  prepareDerived(town);

  const summary = (state: typeof city) => {
    const zones = buildTrafficZones(state);
    let joined = 0;
    let outside = 0;
    let buildings = 0;
    for (let z = 0; z < TRAFFIC_ZONES; z++) {
      if ((zones.first[z + 1] ?? 0) > (zones.first[z] ?? 0)) joined++;
      outside += zones.outside[z] ?? 0;
      buildings += zones.buildings[z] ?? 0;
    }
    return { zonesJoined: joined, zonesJoinedOutside: outside, joins: zones.node.length, buildings };
  };

  const cases: Record<string, () => void> = {
    "every zone's joins on the 30,000 segment city": () => void buildTrafficZones(city),
    "every zone's joins on the scale town, with its buildings": () => void buildTrafficZones(town),
  };
  const meanMs: Record<string, number> = {};
  const maxMs: Record<string, number> = {};
  for (const [name, fn] of Object.entries(cases)) {
    collect();
    const result = await bench(name, { writeResult: `bench-results/traffic-zones-${name.replace(/[^a-z0-9]+/gi, "-")}.json`, async: false }, fn).run({
      iterations: 20,
      time: 0,
      warmupIterations: 2,
      warmupTime: 0,
    });
    meanMs[name] = round(result.latency.mean);
    maxMs[name] = round(result.latency.max);
  }
  const report = { city: summary(city), town: summary(town), meanMs, maxMs };
  await annotate(JSON.stringify(report, null, 2), "traffic zones");
  expect(report.city.joins).toBeGreaterThan(0);
  expect(report.town.buildings).toBeGreaterThan(0);
  for (const name of Object.keys(cases)) hold("traffic.zones", name, { mean: meanMs[name] ?? Infinity });
}, 600_000);
