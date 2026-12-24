import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { writeFileSync } from "node:fs";
import {
  ROAD_TYPES,
  ZONING_BALANCE,
  cellAt,
  createState,
  creditMilestones,
  fundCity,
  generateTerrain,
  heightAt,
  landValueAt,
  serialize,
  step,
  submit,
  type SimState,
} from "../packages/sim/src/index";
import { isSegment, segmentIdLimit } from "../packages/sim/src/roads/network";
import { BACKWARD, FORWARD, MORNING_PEAK, TRAFFIC_FIGURES, TRAFFIC_PERIODS, earlierPasses, trafficIndex } from "../packages/sim/src/traffic/traffic";
import { TRAFFIC_BALANCE } from "../packages/sim/src/traffic/balance";
import { syncCells } from "../packages/sim/src/zoning/cell-index";
import { frames, openCity, overlayButton } from "./helpers";

// M5-17 (#481): congestion and road noise in land value. On seed 2026's flat
// square, an avenue runs east in two pieces, the west one jammed at the
// morning peak and the east one quiet. 250 m south, an avenue dips into a
// tunnel and comes up again, with a street 40 m north of it whose cells run
// over the tunnel's whole length.
//
// The city is built in Node with the sim, with an assignment's figures put
// in state as one would land them, and saved paused, so no job replaces
// them while the test reads the overlay. The overlay shows the jammed
// avenue's ground darker than the quiet one's, and the readout gives
// "Traffic" and "Noise" among the parts. Over the tunnel the street's cells
// read no noise; at each mouth they do.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    camera: Promise<{
      rig: { setPose(position: Vec3, target: Vec3): void };
      project(x: number, y: number, z: number): { x: number; y: number };
    }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(180_000);

const SEED = 2026;
const CELL = ZONING_BALANCE.cellSize;
const terrain = generateTerrain(SEED);
const AVENUE_Z = 4600;
const SPLIT_X = 4400;
const TUNNEL_Z = 4850;
const STREET_Z = 4810;

let seq = 0;
function road(state: SimState, from: [number, number], to: [number, number], type: string, level = "ground", toLevel = level): void {
  const c = { seq: ++seq, playerId: "fixture", type: "BuildRoad", payload: { from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, type, level, toLevel } };
  const result = submit(state, c);
  if (!result.ok) throw new Error(`road ${JSON.stringify(c.payload)} refused: ${result.reason}`);
  for (let i = 0; i < 2000 && state.log.at(-1)?.seq !== c.seq; i++) step(state);
  if (state.log.at(-1)?.seq !== c.seq) throw new Error("a road did not apply");
}

/** The centre of the front cell at x on the side of the road at z `zRoad` that `sign` points to, and whether it has a cell. */
function frontCell(state: SimState, x: number, zRoad: number, sign: -1 | 1): [number, number] {
  for (let d = 0; d < 40; d += 0.5) {
    const cell = cellAt(state, x, zRoad + sign * d);
    if (cell && cell.depth === 0) return [x, zRoad + sign * (d + CELL / 2)];
  }
  throw new Error(`no front cell beside (${x}, ${zRoad})`);
}

function trafficCity(): { bytes: Uint8Array; jammed: [number, number]; quiet: [number, number]; overTunnel: [number, number]; mouths: [number, number][] } {
  seq = 0;
  const state = createState(SEED);
  creditMilestones(state);
  // A tunnel costs ten times a ground road.
  fundCity(state, 50_000_000);
  road(state, [4150, AVENUE_Z], [SPLIT_X, AVENUE_Z], "avenue");
  road(state, [SPLIT_X, AVENUE_Z], [4650, AVENUE_Z], "avenue");
  road(state, [4100, STREET_Z], [4100 + CELL * 72, STREET_Z], "street");
  road(state, [4150, TUNNEL_Z], [4350, TUNNEL_Z], "avenue", "ground", "tunnel");
  road(state, [4350, TUNNEL_Z], [4550, TUNNEL_Z], "avenue", "tunnel");
  road(state, [4550, TUNNEL_Z], [4650, TUNNEL_Z], "avenue", "tunnel", "ground");
  // Two ticks on: the figures date from the tick before this one, after every road's stamp.
  step(state);
  step(state);
  syncCells(state);
  // The morning peak's figures, as an assignment that started on the last tick would leave them: the west avenue at 1.6 times its capacity, the east at a tenth, the tunnelled avenue at its capacity.
  const avenue = ROAD_TYPES.findIndex((t) => t.id === "avenue");
  const t = ROAD_TYPES[avenue];
  // Each direction has half the avenue's lanes (#568), and the load on both.
  const perHour = ((t?.lanes ?? 0) / 2) * (t?.capacityPerLane ?? 0);
  const n = segmentIdLimit(state.roads);
  const volume = new Float64Array(n * TRAFFIC_FIGURES);
  const r = state.roads;
  for (let seg = 0; seg < n; seg++) {
    if (!isSegment(r, seg) || r.segType[seg] !== avenue) continue;
    const z = r.nodeZ[r.segA[seg] ?? 0] ?? 0;
    const x = Math.max(r.nodeX[r.segA[seg] ?? 0] ?? 0, r.nodeX[r.segB[seg] ?? 0] ?? 0);
    const load = z === TUNNEL_Z ? 1 : x <= SPLIT_X ? 1.6 : 0.1;
    for (const dir of [FORWARD, BACKWARD]) volume[trafficIndex(seg, MORNING_PEAK, dir)] = load * perHour * TRAFFIC_BALANCE.periods.hours.morningPeak;
  }
  const empty = () => new Float64Array(n * TRAFFIC_FIGURES);

  // A job that routed the morning peak alone, as its output would have named it (#569).
  const periodFrom = Float64Array.from({ length: TRAFFIC_PERIODS }, (_, p) => (p === MORNING_PEAK ? state.tick - 1 : -1));
  state.traffic = { ...state.traffic, from: state.tick - 1, periodFrom, volume, freight: empty(), time: empty(), routed: empty(), ...earlierPasses(empty()) };
  state.speed = 0;
  const jammed = frontCell(state, 4250, AVENUE_Z, -1);
  const quiet = frontCell(state, 4550, AVENUE_Z, -1);
  const overTunnel = frontCell(state, 4420, STREET_Z, -1);
  const mouths = [frontCell(state, 4160, STREET_Z, -1), frontCell(state, 4610, STREET_Z, -1)];
  // What the page should read, worked out here first.
  const at = (p: [number, number]) => {
    const cell = cellAt(state, p[0], p[1]);
    return cell ? landValueAt(state, cell) : null;
  };
  expect(at(jammed)?.congestion).toBeGreaterThan(0);
  expect(at(quiet)?.congestion).toBe(0);
  expect(at(overTunnel)?.noise).toBe(0);
  for (const m of mouths) expect(at(m)?.noise).toBeGreaterThan(0);
  return { bytes: serialize(state), jammed, quiet, overTunnel, mouths };
}

async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  const g = heightAt(terrain, x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * 0.75], [x, g, z]] as const);
  await page.waitForFunction(() => document.body.dataset["buildingsPending"] === "0" && (!document.body.dataset["overlay"] || document.body.dataset["cellsPending"] === "0"), null, { timeout: 60_000 });
  await frames(page, 4);
}

async function moveTo(page: Page, x: number, z: number): Promise<void> {
  const p = await page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, heightAt(terrain, x, z), z] as const);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await frames(page, 3);
}

async function readout(page: Page): Promise<{ value: number; congestion: number; noise: number; text: string }> {
  const r = page.locator("#land-value-readout");
  await expect(r).toBeVisible();
  const num = async (name: string) => Number(await r.getAttribute(`data-${name}`));
  return { value: await num("value"), congestion: await num("congestion"), noise: await num("noise"), text: (await r.innerText()).replace(/\s+/g, " ") };
}

async function attach(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name.replace(/[^a-z0-9]+/gi, "-")}.png`);
  writeFileSync(path, await page.screenshot());
  await testInfo.attach(name, { path, contentType: "image/png" });
}

test("the land value overlay takes congestion and road noise off the ground, none over a tunnel and some at its mouths", async ({ page }, testInfo) => {
  const city = trafficCity();
  await openCity(page, city.bytes, { name: "Road noise", timeout: 120_000 });
  await look(page, SPLIT_X, AVENUE_Z, 260);
  await (await overlayButton(page, "landValue")).click();
  await expect(page.locator("#overlay-landValue")).toHaveAttribute("aria-pressed", "true");
  await page.waitForFunction(() => document.body.dataset["cellsPending"] === "0", null, { timeout: 60_000 });
  await frames(page, 4);

  // The jammed avenue: congestion and noise both taken off, and named in the readout.
  await moveTo(page, city.jammed[0], city.jammed[1]);
  const jammed = await readout(page);
  expect(jammed.congestion).toBeGreaterThan(0);
  expect(jammed.noise).toBeGreaterThan(0);
  expect(jammed.text).toContain("Traffic −");
  expect(jammed.text).toContain("Noise −");
  await attach(page, testInfo, "jammed avenue, west, beside a quiet one, east");

  // The quiet avenue: the same road access, worth more.
  await moveTo(page, city.quiet[0], city.quiet[1]);
  const quiet = await readout(page);
  expect(quiet.congestion).toBe(0);
  expect(quiet.text).not.toContain("Traffic");
  expect(quiet.value).toBeGreaterThan(jammed.value);
  await attach(page, testInfo, "quiet avenue");

  // Over the tunnel: no noise. At its mouths: noise.
  await page.mouse.move(5, 400);
  await look(page, 4400, STREET_Z + 20, 340);
  await moveTo(page, city.overTunnel[0], city.overTunnel[1]);
  const over = await readout(page);
  expect(over.noise).toBe(0);
  expect(over.text).not.toContain("Noise");
  await attach(page, testInfo, "street over a tunnel");
  const mouths = [];
  for (const m of city.mouths) {
    await moveTo(page, m[0], m[1]);
    const r = await readout(page);
    expect(r.noise).toBeGreaterThan(0);
    expect(r.text).toContain("Noise −");
    // The west mouth's readout runs into the screen; the east one's would run off it.
    if (mouths.length === 0) await attach(page, testInfo, "street at the tunnel's west mouth");
    mouths.push(r);
  }
  console.log(`M5-17 land value: jammed ${jammed.value} (${jammed.text}), quiet ${quiet.value} (${quiet.text}), over the tunnel ${over.value} (${over.text}), mouths ${mouths.map((m) => `${m.value} (${m.text})`).join("; ")}`);
});
