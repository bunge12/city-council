import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import {
  ROAD_TYPES,
  createState,
  creditMilestones,
  fundCity,
  generateTerrain,
  heightAt,
  roadTypeIndex,
  serialize,
  step,
  submit,
  unlockMilestone,
  type SimState,
} from "../packages/sim/src/index";
import { diamondInterchange } from "../packages/sim/test/interchange";
import { SEED, groundAt } from "./road-fixtures";
import { frames, openCity } from "./helpers";

// Issue M5-26 (#527): the highway ramp in the road tool. In a city past the
// highway's milestone, with a highway and a street beside it, the player
// picks Highway ramp with I and draws one from the highway's side to the
// street. The readout prices it at the highway's price per lane-metre for
// its one lane, and it is built: a street could not join the highway there.
// Then a diamond interchange built from highway ramps, and ramps onto
// elevated highways, a steep one across a gore and one onto a bent
// highway at a junction, for the pull requests' screenshots.
//
// The cities are built in Node with the sim and saved paused, and the page
// holds the worker's clock (`?heldclock`), so the sim steps only when the
// spec says and nothing moves between the readout and the charge.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    mirror: { state: { roads: { segType: ArrayLike<number>; segFlags: ArrayLike<number> } } | null };
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(150_000);

const terrain = generateTerrain(SEED);
/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["HIGHWAY_RAMPS_EVIDENCE_DIR"];
const RAMP = roadTypeIndex("highwayRamp");
const PER_METRE = ROAD_TYPES[RAMP]?.buildCostPerMetre ?? NaN;
/** Where the diamond is centred: the replay fixture's place, on ground gentle enough for it. */
const DIAMOND_AT: [number, number] = [5500, 1500];

/** A new city past the highway's milestone, funded. */
function city(): SimState {
  const state = createState(SEED);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  return state;
}

let seq = 0;
/** Builds `payload` in Node, stepping until it applies, and throws on a refusal. */
function build(state: SimState, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type: "BuildRoad", payload });
  if (!result.ok) throw new Error(`fixture road ${JSON.stringify(payload)} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
}

const at = (x: number, z: number) => ({ x, z });

async function look(page: Page, x: number, z: number, height: number, back = 0.75): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * back], [x, g, z]] as const);
  await frames(page, 4);
}

async function screenAt(page: Page, x: number, z: number): Promise<{ x: number; y: number }> {
  const h = Math.max(heightAt(terrain, x, z), terrain.waterLevel);
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, h, z] as const);
}

let shotNo = 0;
/** A screenshot for the pull request: the page, or `what` with `around` CSS pixels of the page round it. */
async function attach(page: Page, testInfo: TestInfo, name: string, what?: Locator, around = 0): Promise<void> {
  const file = `${String(++shotNo).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-")}.png`;
  const path = testInfo.outputPath(file);
  const box = what ? await what.boundingBox() : null;
  const clip = box ? { x: Math.max(0, box.x - around), y: Math.max(0, box.y - around), width: box.width + 2 * around, height: box.height + 2 * around } : undefined;
  const png = await page.screenshot(clip ? { clip } : {});
  writeFileSync(path, png);
  if (EVIDENCE) {
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(`${EVIDENCE}/${file}`, png);
  }
  await testInfo.attach(name, { path, contentType: "image/png" });
}

const rampsBuilt = (page: Page) =>
  page.evaluate((type) => {
    const r = window.cityCouncil.mirror.state?.roads;
    if (!r) return 0;
    let n = 0;
    for (let s = 0; s < r.segFlags.length; s++) if (((r.segFlags[s] ?? 0) & 1) !== 0 && r.segType[s] === type) n++;
    return n;
  }, RAMP);

test("a highway ramp is picked with I, priced per lane-metre and built off a highway's side onto a street", async ({ page }, testInfo) => {
  await test.step("the ramp leaves the highway along its length and lands on the street beside it", async () => {
    const state = city();
    // Seed 2026's ground near z 2800 is gentle enough for a highway, as highways.spec.ts draws it.
    build(state, { from: at(4000, 2800), to: at(4600, 2800), type: "highway" });
    build(state, { from: at(4000, 2650), to: at(4600, 2650), type: "street" });
    await openCity(page, serialize(state), { query: "webgl&heldclock", name: "Highway ramps" });
    // South of the drawing, so the highway end stays above the road tray (#819 made it taller).
    await look(page, 4300, 2765, 380);
    await page.keyboard.press("KeyR");
    await page.keyboard.press("KeyI");
    const ramp = page.locator("#road-type-highwayRamp");
    await expect(ramp).toHaveAttribute("aria-pressed", "true");
    await expect(ramp).not.toHaveAttribute("data-locked", "true");
    await expect(ramp).toHaveAttribute("title", "Highway ramp (I)");
    await attach(page, testInfo, "the road types with Highway ramp picked", page.locator("#road-menu"), 20);

    const a = await screenAt(page, 4200, 2800);
    const b = await screenAt(page, 4320, 2650);
    await page.mouse.click(a.x, a.y);
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await frames(page, 3);
    const readout = page.locator("#road-readout");
    await expect(readout).toHaveAttribute("data-ok", "true");
    const length = Number(await readout.getAttribute("data-length"));
    const cost = Number(await readout.getAttribute("data-cost"));
    // The pointer lands on the grid near each end, so the length is read back rather than assumed.
    expect(cost).toBe(Math.round(length * PER_METRE));
    // A ramp lane's $3,000 a metre, plus the shoulders beside it since #813: within a tenth of the lane alone.
    expect(PER_METRE).toBeGreaterThanOrEqual(3000);
    expect(PER_METRE).toBeLessThan(3300);
    await attach(page, testInfo, "a highway ramp from the highway's side to the street, priced per lane-metre");
    await page.mouse.click(b.x, b.y);
    await frames(page, 2);
    await page.evaluate(() => window.cityCouncil.advance(1));
    await expect.poll(() => rampsBuilt(page)).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await page.mouse.move(10, 10);
    await frames(page, 4);
    await look(page, 4260, 2725, 180, 0.9);
    await attach(page, testInfo, "the ramp built, one lane and one way, leaving the highway and landing on the street");
  });

  await test.step("a diamond interchange built from highway ramps", async () => {
    const state = city();
    for (const road of diamondInterchange(...DIAMOND_AT)) build(state, road.payload);
    await openCity(page, serialize(state), { query: "webgl&heldclock", name: "Diamond interchange" });
    await expect.poll(() => rampsBuilt(page)).toBeGreaterThanOrEqual(4);
    await look(page, DIAMOND_AT[0], DIAMOND_AT[1], 520);
    await attach(page, testInfo, "a diamond interchange from above");
    await look(page, DIAMOND_AT[0] - 240, DIAMOND_AT[1], 160, 1.1);
    await attach(page, testInfo, "the west ramps, one leaving the overpass and one joining it, landing at one junction on the street");
    await look(page, DIAMOND_AT[0] - 260, DIAMOND_AT[1] + 20, 40, 1.0);
    await attach(page, testInfo, "the gore where the north-west ramp leaves the overpass, with its channelizing line and the ramp's edge lines");
  });

  await test.step("a steep ramp joins an elevated highway across a gore, ramps leave one bent where its pieces meet, and a ramp onto a sharply bent one gets a junction with railings", async () => {
    const state = city();
    // A straight elevated highway, and a ramp climbing onto it about 79 degrees off its line.
    build(state, { from: at(3800, 2800), to: at(4100, 2800), type: "highway", level: "ground", toLevel: "elevated1" });
    build(state, { from: at(4100, 2800), to: at(4600, 2800), type: "highway", level: "elevated1" });
    build(state, { from: at(4600, 2800), to: at(4900, 2800), type: "highway", level: "elevated1", toLevel: "ground" });
    build(state, { from: at(4000, 2550), to: at(4700, 2550), type: "avenue" });
    build(state, { from: at(4250, 2550), to: at(4300, 2800), type: "highwayRamp", level: "ground", toLevel: "elevated1" });
    // An elevated highway bent about 3 degrees where two of its pieces meet, with a ramp leaving it there and one joining it.
    build(state, { from: at(3800, 3300), to: at(4300, 3300), type: "highway", level: "elevated1" });
    build(state, { from: at(4300, 3300), to: at(4800, 3274), type: "highway", level: "elevated1" });
    build(state, { from: at(4300, 3300), to: at(4450, 3150), type: "highwayRamp", level: "elevated1", toLevel: "ground" });
    build(state, { from: at(4380, 3450), to: at(4300, 3300), type: "highwayRamp", level: "ground", toLevel: "elevated1" });
    // An elevated highway bent about 23 degrees at a node, on ground that is not flat: the ramp joins it across a gore (#990).
    const [x, z] = [4750, 7235];
    build(state, { from: at(x - 500, z + 50), to: at(x - 250, z + 50), type: "highway", level: "ground", toLevel: "elevated1" });
    build(state, { from: at(x - 250, z + 50), to: at(x, z), type: "highway", level: "elevated1" });
    build(state, { from: at(x, z), to: at(x + 250, z + 50), type: "highway", level: "elevated1" });
    build(state, { from: at(x + 250, z + 50), to: at(x + 500, z + 50), type: "highway", level: "elevated1", toLevel: "ground" });
    build(state, { from: at(x - 300, z - 250), to: at(x + 300, z - 250), type: "avenue" });
    build(state, { from: at(x - 150, z - 250), to: at(x, z), type: "highwayRamp", level: "ground", toLevel: "elevated1" });
    await openCity(page, serialize(state), { query: "webgl&heldclock", name: "Ramps onto elevated highways" });
    await expect.poll(() => rampsBuilt(page)).toBeGreaterThanOrEqual(4);
    await look(page, 4330, 2800, 90, 1.0);
    await attach(page, testInfo, "a steep ramp joins the elevated highway, which runs on through with its lanes and railings");
    await look(page, 4300, 3290, 110, 0.9);
    await attach(page, testInfo, "ramps leave and join an elevated highway where its pieces meet at a slight bend: its lanes, lines and railings run on");
    await look(page, x, z, 25, 1.6);
    await attach(page, testInfo, "a ramp onto a bent elevated highway joins it from the side, across a gore, with the railing open there");
  });
});

// The gores of ramps on elevated and curved highways: a test of its own, each scene a city of its own, so neither half runs
// near its time limit on the slowest runners (#885).
test("ramps leave elevated and curved highways across gores, with railings open only at each gore", async ({ page }, testInfo) => {
  await test.step("ramps close together on short pieces of an elevated highway leave across gores that run on past where the pieces meet", async () => {
    const state = city();
    /** An elevated highway along `z`, split at each of `splits` metres from `x`. */
    const line = (x: number, z: number, splits: number[]) => {
      const stops = [x - 400, ...splits.map((d) => x + d), x + 400];
      for (let k = 0; k + 1 < stops.length; k++) build(state, { from: at(stops[k] ?? 0, z), to: at(stops[k + 1] ?? 0, z), type: "highway", level: "elevated1" });
    };
    // An off-ramp to the south, and 40 m on an on-ramp from the north-west: their gores share a stretch of highway, one on each side.
    line(4300, 2300, []);
    build(state, { from: at(4300, 2300), to: at(4450, 2400), type: "highwayRamp", level: "elevated1", toLevel: "ground" });
    build(state, { from: at(4190, 2200), to: at(4340, 2300), type: "highwayRamp", level: "ground", toLevel: "elevated1" });
    // A curved off-ramp from the middle of a 60 m piece: its gore runs on over the next.
    line(5500, 2300, [-30, 30]);
    build(state, { from: at(5500, 2300), to: at(5650, 2420), control: at(5580, 2342), type: "highwayRamp", level: "elevated1", toLevel: "ground" });
    await openCity(page, serialize(state), { query: "webgl&heldclock", name: "Ramps close together" });
    await expect.poll(() => rampsBuilt(page)).toBeGreaterThanOrEqual(3);
    await look(page, 4320, 2300, 110, 0.9);
    await attach(page, testInfo, "an off-ramp and an on-ramp 40 m apart on opposite sides of an elevated highway, each across its own gore");
    await look(page, 5520, 2300, 45, 0.9);
    await attach(page, testInfo, "a curved off-ramp's gore runs on past where two pieces of the highway meet, its railing open across both");
  });

  await test.step("ramps built in pieces, beside a ramp on the other side, and where a highway ends leave an elevated highway with no railing across its deck", async () => {
    const state = city();
    // A ramp built as a 14.4 m level piece and then a piece down to a street, and 10 m on a ramp off the other side.
    build(state, { from: at(3900, 2300), to: at(4700, 2300), type: "highway", level: "elevated1" });
    build(state, { from: at(4300, 2300), to: at(4312, 2308), type: "highwayRamp", level: "elevated1" });
    build(state, { from: at(4312, 2308), to: at(4369, 2346), type: "highwayRamp", level: "elevated1", toLevel: "ground" });
    build(state, { from: at(4369, 2346), to: at(4369, 2446), type: "street" });
    build(state, { from: at(4369, 2346), to: at(4269, 2346), type: "street" });
    build(state, { from: at(4310, 2300), to: at(4460, 2200), type: "highwayRamp", level: "elevated1", toLevel: "ground" });
    // A highway that ends where two ramps leave it, one on in line and one off to the south, its first piece 27.3 m.
    build(state, { from: at(5100, 2800), to: at(5500, 2800), type: "highway", level: "elevated1" });
    build(state, { from: at(5500, 2800), to: at(5650, 2800), type: "highwayRamp", level: "elevated1" });
    build(state, { from: at(5500, 2800), to: at(5504, 2827), type: "highwayRamp", level: "elevated1" });
    build(state, { from: at(5504, 2827), to: at(5520, 2935), type: "highwayRamp", level: "elevated1" });
    await openCity(page, serialize(state), { query: "webgl&heldclock", name: "Ramps in pieces" });
    await expect.poll(() => rampsBuilt(page)).toBeGreaterThanOrEqual(7);
    await look(page, 4320, 2310, 70, 0.9);
    await attach(page, testInfo, "a ramp built in two pieces leaves across a gore that runs onto its second piece, beside a ramp off the other side 10 m on");
    await look(page, 5505, 2810, 60, 0.9);
    await attach(page, testInfo, "a highway that ends in two ramps: the south ramp is cut back where its kerb clears the highway's, with no railing across the deck");
  });

  await test.step("ramps leave a curved highway across gores that follow its kerb, on the ground and off it", async () => {
    const state = city();
    // Two highways curving north on seed 2026's gentle ground near z 2800, one on the ground and one elevated.
    for (const [z, level] of [[2900, "ground"], [3400, "elevated1"]] as const) {
      build(state, { from: at(3900, z), to: at(4700, z), control: at(4300, z - 200), type: "highway", level });
      /** The highway's centre line at `x`: x runs evenly along the curve, so its parameter is linear in x. */
      const on = (x: number) => {
        const t = (x - 3900) / 800;
        return at(x, z - 400 * t * (1 - t));
      };
      // Off the outside of the curve, north, and off the inside, south, each about 35 to 40 degrees off the highway.
      const out = on(4240);
      const inn = on(4400);
      build(state, { from: out, to: at(out.x + 120, out.z - 100), type: "highwayRamp", level, toLevel: "ground" });
      build(state, { from: inn, to: at(inn.x + 130, inn.z + 110), type: "highwayRamp", level, toLevel: "ground" });
    }
    await openCity(page, serialize(state), { query: "webgl&heldclock", name: "Ramps off curved highways" });
    await expect.poll(() => rampsBuilt(page)).toBeGreaterThanOrEqual(4);
    await look(page, 4300, 2850, 300, 0.9);
    await attach(page, testInfo, "ramps off a curved highway on the ground: its lanes run on through each gore");
    await look(page, 4260, 2785, 60, 1.0);
    await attach(page, testInfo, "the gore where a ramp leaves the outside of the curve");
    await look(page, 4300, 3350, 300, 0.9);
    await attach(page, testInfo, "ramps off a curved elevated highway, its railing open only at each gore");
    await look(page, 4420, 3325, 60, 1.0);
    await attach(page, testInfo, "the gore where a ramp leaves the inside of the elevated curve");
  });
});
