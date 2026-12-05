import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import {
  BUILDING_TYPES,
  LEVEL_ELEVATED_1,
  LEVEL_GROUND,
  LEVEL_TUNNEL,
  ROAD_LEVELS,
  ROAD_TYPES,
  cellAt,
  createState,
  creditMilestones,
  fundCity,
  generateTerrain,
  heightAt,
  segmentCostMultiplier,
  serialize,
  step,
  submit,
  syncCells,
  unlockMilestone,
  type SimState,
} from "../packages/sim/src/index";
import { addBuilding } from "../packages/sim/src/buildings/buildings";
import { lotProblem } from "../packages/sim/src/buildings/where";
import { finishConstruction } from "./building-fixtures";
import { SEED, buildRoads, groundAt } from "./road-fixtures";
import { frames, openCity } from "./helpers";

// Issue M5-09: the underground view and the bulldozer's new targets. A
// tunnel runs under a row of houses. In the normal view it is hidden: the
// terrain covers it and the bulldozer picks the house above it. 6 or the
// Underground button opens the view: the houses go, the terrain fades and
// the tunnel is drawn, and the bulldozer picks it and charges its tag's
// price, demolition at the tunnel's multiple less its refund. Back in the
// normal view, an elevated road and the ramp up to it are bulldozed where
// their decks are drawn, each charged its tag's price at the elevated
// multiple.
//
// The city is built in Node with the sim and saved paused, and the page
// holds the worker's clock (`?heldclock`), so the sim steps only when the
// spec says and nothing moves between the tag and the charge.

type Vec3 = readonly [number, number, number];
interface SceneObject {
  visible: boolean;
  name: string;
  children: SceneObject[];
  material?: { name: string };
}
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    mirror: {
      state: {
        budget: { treasury: number };
        log: unknown[];
        logSpent: number[];
        buildings: { flags: ArrayLike<number> };
        roads: {
          segFlags: ArrayLike<number>;
          segA: ArrayLike<number>;
          segB: ArrayLike<number>;
          segLength: ArrayLike<number>;
          segLevelA: ArrayLike<number>;
          segLevelB: ArrayLike<number>;
          nodeX: ArrayLike<number>;
          nodeZ: ArrayLike<number>;
        };
      } | null;
    };
    view: Promise<{ scene: { getObjectByName(name: string): SceneObject | undefined; traverse(fn: (o: SceneObject) => void): void } }>;
    camera: Promise<{
      rig: { setPose(position: Vec3, target: Vec3): void };
      project(x: number, y: number, z: number): { x: number; y: number };
      pickSegmentAt(sx: number, sy: number): number;
      pickBuildingAt(sx: number, sy: number): number;
    }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(240_000);

const terrain = generateTerrain(SEED);
const CELL = 8;
/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["UNDERGROUND_EVIDENCE_DIR"];
const STREET = (() => {
  const t = ROAD_TYPES.find((r) => r.id === "street");
  if (!t) throw new Error("no street type");
  return t;
})();

/** The houses' street, running east from (4200, 4600), and the tunnel's line under the houses on its north side. */
const HOUSES_Z = 4600;
const TUNNEL_Z = 4575;
/** The elevated road's line, north of the block, and where it goes up. */
const RAISED_Z = 4800;

const cellCentre = (p: number, k: number): [number, number] => [4200 + CELL * p + CELL / 2, HOUSES_Z - 5 - CELL * k - CELL / 2];

function submitRoad(state: SimState, payload: Record<string, unknown>): void {
  const result = submit(state, { seq: state.log.length + 1, playerId: "fixture", type: "BuildRoad", payload: { type: "street", ...payload } });
  if (!result.ok) throw new Error(`fixture road ${JSON.stringify(payload)} refused: ${result.reason}`);
  step(state);
}

/**
 * A street with houses along its north side and an empty street behind
 * them, a tunnel under the houses that goes down on a ramp west of them, and
 * an elevated street north of the block that goes up on a ramp.
 */
function city(): { state: SimState; houses: number } {
  const state = createState(SEED);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  buildRoads(state, [
    [[4200, HOUSES_Z], [4392, HOUSES_Z], "street"],
    [[4200, 4480], [4392, 4480], "street"],
  ]);
  syncCells(state);
  for (let p = 0; p < 24; p++) {
    for (let k = 0; k < 6; k++) {
      const [x, z] = cellCentre(p, k);
      const cell = cellAt(state, x, z);
      if (!cell) continue;
      state.cells.zone[cell.index] = 1;
      state.cells.density[cell.index] = 1;
    }
  }
  const type = BUILDING_TYPES.findIndex((t) => t.id === "single-family-home");
  let houses = 0;
  for (let p = 0; p + 1 < 24; p += 2) {
    const [x, z] = cellCentre(p, 0);
    const cell = cellAt(state, x, z);
    if (!cell) continue;
    const shape = { first: { seg: cell.segment, side: cell.side, place: cell.place, dir: 0 }, width: 2, depth: 4, back: null };
    if (lotProblem(state, shape, 1, 1) !== null) continue;
    const lot = { firstSeg: cell.segment, firstSide: cell.side, firstPlace: cell.place, dir: 0, width: 2, depth: 4, backSeg: 0, backSide: 0, backPlace: 0, backDir: 0, backDepth: 0 };
    addBuilding(state, { ...lot, type, residents: 3, variant: p * 7 });
    houses++;
  }
  finishConstruction(state);
  // Under the houses, as a player would draw it: a street from the west, down on a ramp, then on in the tunnel. It takes no house.
  submitRoad(state, { from: { x: 3890, z: TUNNEL_Z }, to: { x: 3950, z: TUNNEL_Z } });
  submitRoad(state, { from: { x: 3950, z: TUNNEL_Z }, to: { x: 4150, z: TUNNEL_Z }, toLevel: "tunnel" });
  submitRoad(state, { from: { x: 4150, z: TUNNEL_Z }, to: { x: 4420, z: TUNNEL_Z }, level: "tunnel" });
  // North of the block: up on a ramp from the west, then on along the deck.
  submitRoad(state, { from: { x: 4000, z: RAISED_Z }, to: { x: 4200, z: RAISED_Z }, toLevel: "elevated1" });
  submitRoad(state, { from: { x: 4200, z: RAISED_Z }, to: { x: 4420, z: RAISED_Z }, level: "elevated1" });
  return { state, houses };
}

/** Looks at (x, z) from `height` up, from the south. */
async function look(page: Page, x: number, z: number, height: number, back = 0.75): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * back], [x, g, z]] as const);
  await page.waitForFunction(() => document.body.dataset["buildingsPending"] === "0" && document.body.dataset["buildingsSettled"] === "true", null, { timeout: 60_000 });
  await frames(page, 4);
}

async function screenAt(page: Page, x: number, z: number, lift = 0): Promise<{ x: number; y: number }> {
  const h = heightAt(terrain, x, z) + lift;
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, h, z] as const);
}

async function moveTo(page: Page, x: number, z: number, lift = 0): Promise<{ x: number; y: number }> {
  const p = await screenAt(page, x, z, lift);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await frames(page, 3);
  return p;
}

let shotNo = 0;
async function attach(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const file = `${String(++shotNo).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-")}.png`;
  const path = testInfo.outputPath(file);
  const png = await page.screenshot();
  writeFileSync(path, png);
  if (EVIDENCE) {
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(`${EVIDENCE}/${file}`, png);
  }
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/** The live segment along z = `z` covering x = `x`, its levels at A and B, and its length. */
const segmentOver = (page: Page, x: number, z: number) =>
  page.evaluate(
    ([x, z]) => {
      const r = window.cityCouncil.mirror.state?.roads;
      if (!r) return null;
      for (let s = 0; s < r.segFlags.length; s++) {
        if (((r.segFlags[s] ?? 0) & 1) === 0) continue;
        const a = r.segA[s] ?? 0;
        const b = r.segB[s] ?? 0;
        if (r.nodeZ[a] !== z || r.nodeZ[b] !== z) continue;
        const x0 = Math.min(r.nodeX[a] ?? 0, r.nodeX[b] ?? 0);
        const x1 = Math.max(r.nodeX[a] ?? 0, r.nodeX[b] ?? 0);
        if (x0 <= x && x <= x1) return { id: s, levelA: r.segLevelA[s] ?? 0, levelB: r.segLevelB[s] ?? 0, length: r.segLength[s] ?? 0, x0, x1 };
      }
      return null;
    },
    [x, z] as const,
  );

const logLength = (page: Page) => page.evaluate(() => window.cityCouncil.mirror.state?.log.length ?? 0);
const lastSpent = (page: Page) => page.evaluate(() => window.cityCouncil.mirror.state?.logSpent.at(-1) ?? NaN);
const treasury = (page: Page) => page.evaluate(() => window.cityCouncil.mirror.state?.budget.treasury ?? NaN);
const liveHouses = (page: Page) => page.evaluate(() => Array.from(window.cityCouncil.mirror.state?.buildings.flags ?? []).filter((f) => (f & 1) !== 0).length);

/** What the scene draws: whether each named group shows and how many things it holds, and the terrain's material. */
const drawn = (page: Page) =>
  page.evaluate(async () => {
    const scene = (await window.cityCouncil.view).scene;
    const group = (name: string) => {
      const g = scene.getObjectByName(name);
      return { visible: g?.visible ?? false, count: g?.children.length ?? 0 };
    };
    let terrain = "";
    scene.traverse((o) => {
      if (o.material?.name.startsWith("terrain") && o.visible) terrain = o.material.name;
    });
    return {
      buildings: group("buildings"),
      decor: group("decor"),
      tunnels: group("road surfaces below ground"),
      roads: group("road surfaces"),
      outlines: group("road outlines"),
      props: group("road props"),
      terrain,
    };
  });

/**
 * Bulldozes the whole road under the pointer, with Shift held: checks the
 * tag names road `id` and gives its demolition at `multiplier` times the
 * street's, less its refund, then clicks, steps the sim and checks the
 * treasury moved by the tag's price.
 */
async function bulldozeHere(page: Page, at: { x: number; y: number }, seg: { id: number; levelA: number; levelB: number; length: number }, multiplier: number): Promise<void> {
  const tag = page.locator("#bulldoze-tag");
  await page.keyboard.down("Shift");
  await page.mouse.move(at.x + 1, at.y, { steps: 2 });
  await page.mouse.move(at.x, at.y, { steps: 2 });
  await frames(page, 3);
  await expect(tag).toHaveAttribute("data-kind", "road");
  await expect(tag).toHaveAttribute("data-ids", String(seg.id));
  await expect(tag).toHaveAttribute("data-ok", "true");
  expect(segmentCostMultiplier(seg.levelA, seg.levelB, STREET)).toBe(multiplier);
  const demolition = Number(await tag.getAttribute("data-road-demolition"));
  const refund = Number(await tag.getAttribute("data-refund"));
  const cost = Number(await tag.getAttribute("data-cost"));
  // The whole segment, at its level's multiple of the street's price a metre, rounded once.
  expect(Math.abs(demolition - seg.length * STREET.demolitionCostPerMetre * multiplier)).toBeLessThanOrEqual(1);
  expect(cost).toBe(demolition - refund);
  expect(Number(await tag.getAttribute("data-buildings"))).toBe(0);
  const before = await treasury(page);
  const logged = await logLength(page);
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up("Shift");
  await frames(page, 2);
  // Stepped one tick at a time until the bulldoze lands; with the clock held nothing else is charged on the way.
  await expect
    .poll(async () => {
      await page.evaluate(() => window.cityCouncil.advance(1));
      return logLength(page);
    })
    .toBe(logged + 1);
  expect(await lastSpent(page)).toBe(cost);
  expect(await treasury(page)).toBe(before - cost);
}

test("a tunnel under houses is hidden until the underground view, where the bulldozer picks it at its tag's price, and an elevated road and its ramp are bulldozed where their decks are drawn", async ({ page }, testInfo) => {
  const { state, houses } = city();
  expect(houses).toBeGreaterThanOrEqual(10);
  await openCity(page, serialize(state), { query: "webgl&heldclock", name: "Underground" });
  // The tunnel took no house.
  expect(await liveHouses(page)).toBe(houses);
  const tunnel = await segmentOver(page, 4300, TUNNEL_Z);
  expect(tunnel).toMatchObject({ levelA: LEVEL_TUNNEL, levelB: LEVEL_TUNNEL });
  if (!tunnel) throw new Error("no tunnel");
  const under = [4300, TUNNEL_Z] as const;

  await test.step("in the normal view the tunnel is hidden under the ground, and the bulldozer picks the house above it", async () => {
    await look(page, 4300, 4560, 150);
    await expect(page.locator("#underground-view")).toHaveAttribute("aria-pressed", "false");
    const now = await drawn(page);
    expect(now.terrain).toBe("terrain");
    expect(now.buildings.visible).toBe(true);
    expect(now.tunnels.count).toBeGreaterThan(0);
    expect(now.outlines).toEqual({ visible: false, count: 0 });
    const p = await screenAt(page, ...under);
    expect(await page.evaluate(async ([x, y]) => (await window.cityCouncil.camera).pickSegmentAt(x, y), [p.x, p.y] as const)).not.toBe(tunnel.id);
    await page.keyboard.press("KeyB");
    await moveTo(page, ...under);
    await expect(page.locator("#bulldoze-tag")).toHaveAttribute("data-kind", "building");
    // Where no house stands over it, the pointer finds nothing: the tunnel is not a target above ground.
    await moveTo(page, 4410, TUNNEL_Z);
    await expect(page.locator("#bulldoze-tag")).toHaveCount(0);
    await attach(page, testInfo, "the normal view: the tunnel hidden under the houses");
  });

  await test.step("where the ramp meets the ground the road goes into a portal, not into the grass", async () => {
    await page.mouse.move(640, 20);
    const ramp = await segmentOver(page, 3951, TUNNEL_Z);
    expect(ramp).toMatchObject({ levelA: LEVEL_GROUND, levelB: LEVEL_TUNNEL });
    const g = groundAt(3950, TUNNEL_Z);
    // Low from the south-west, looking along the approach into the opening.
    await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[3880, g + 30, TUNNEL_Z + 50], [3955, g + 3, TUNNEL_Z]] as const);
    await frames(page, 6);
    await attach(page, testInfo, "the tunnel's portal where the ramp meets the ground");
    // From above and to one side: earth only behind the headwall, none beside the wing walls.
    await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[3915, g + 32, TUNNEL_Z + 45], [3960, g + 1, TUNNEL_Z]] as const);
    await frames(page, 6);
    await attach(page, testInfo, "the tunnel's portal from above, its wing walls standing clear of the earth");
  });

  await test.step("6 opens the underground view: the houses and trees go, the terrain fades and the tunnel is drawn, with the other roads as outlines", async () => {
    await page.keyboard.press("Digit6");
    await expect(page.locator("#underground-view")).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => page.evaluate(() => document.body.dataset["underground"])).toBe("true");
    await frames(page, 4);
    const now = await drawn(page);
    expect(now.terrain).toBe("terrain faded");
    expect(now.buildings.visible).toBe(false);
    expect(now.decor.visible).toBe(false);
    expect(now.props.visible).toBe(false);
    expect(now.roads.visible).toBe(false);
    expect(now.tunnels.visible).toBe(true);
    expect(now.outlines.visible).toBe(true);
    expect(now.outlines.count).toBeGreaterThan(0);
    // No house is picked where none is drawn.
    const p = await screenAt(page, ...under);
    expect(await page.evaluate(async ([x, y]) => (await window.cityCouncil.camera).pickBuildingAt(x, y), [p.x, p.y] as const)).toBe(-1);
    await page.mouse.move(640, 20);
    await frames(page, 3);
    await attach(page, testInfo, "the underground view at street zoom: the tunnel drawn, the houses hidden, the streets as outlines");
  });

  await test.step("the underground view works in every zoom band", async () => {
    await look(page, 4300, 4600, 1200);
    expect((await drawn(page)).tunnels.visible).toBe(true);
    await attach(page, testInfo, "the underground view at district zoom");
    await look(page, 4300, 4600, 3500);
    expect((await drawn(page)).tunnels.visible).toBe(true);
    await attach(page, testInfo, "the underground view at city zoom");
  });

  await test.step("in the underground view the bulldozer picks the tunnel and charges its tag's price, demolition at the tunnel's multiple less its refund", async () => {
    await look(page, 4300, 4560, 150);
    const at = await moveTo(page, ...under, ROAD_LEVELS.tunnel);
    await attach(page, testInfo, "the tunnel's tag in the underground view");
    await bulldozeHere(page, at, tunnel, 10);
    expect(await segmentOver(page, 4300, TUNNEL_Z)).toBeNull();
    expect(await liveHouses(page)).toBe(houses);
  });

  await test.step("6 again closes the view: the houses are back and the outlines go", async () => {
    await page.mouse.move(640, 20);
    await page.locator("#underground-view").click();
    await expect(page.locator("#underground-view")).toHaveAttribute("aria-pressed", "false");
    await frames(page, 4);
    const now = await drawn(page);
    expect(now.terrain).toBe("terrain");
    expect(now.buildings.visible).toBe(true);
    expect(now.outlines).toEqual({ visible: false, count: 0 });
  });

  await test.step("an elevated road is picked where its deck is drawn, and charged its tag's price at the elevated multiple", async () => {
    const deck = await segmentOver(page, 4350, RAISED_Z);
    expect(deck).toMatchObject({ levelA: LEVEL_ELEVATED_1, levelB: LEVEL_ELEVATED_1 });
    if (!deck) throw new Error("no deck");
    await look(page, 4300, RAISED_Z, 120, 1.2);
    // On the ground under the deck the pointer is off the deck as drawn: no target.
    await moveTo(page, 4350, RAISED_Z);
    await expect(page.locator("#bulldoze-tag")).toHaveCount(0);
    const at = await moveTo(page, 4350, RAISED_Z, ROAD_LEVELS.elevated1);
    await attach(page, testInfo, "an elevated road's tag, picked on its deck");
    await bulldozeHere(page, at, deck, 3);
    expect(await segmentOver(page, 4350, RAISED_Z)).toBeNull();
  });

  await test.step("the ramp up to it is picked on its deck and charged its tag's price at the elevated multiple", async () => {
    // It starts at the ground end the road was drawn from, and is as long as a street needs to climb to elevated level 1.
    const ramp = await segmentOver(page, 4001, RAISED_Z);
    expect(ramp).toMatchObject({ levelA: LEVEL_GROUND, levelB: LEVEL_ELEVATED_1 });
    if (!ramp) throw new Error("no ramp");
    // Three quarters of the way up, where it stands well off the ground.
    const x = ramp.x0 + (ramp.x1 - ramp.x0) * 0.75;
    await look(page, x, RAISED_Z, 120, 1.2);
    const at = await moveTo(page, x, RAISED_Z, ROAD_LEVELS.elevated1 * 0.75);
    await attach(page, testInfo, "the ramp's tag, picked on its deck");
    await bulldozeHere(page, at, ramp, 3);
    expect(await segmentOver(page, x, RAISED_Z)).toBeNull();
  });
});
