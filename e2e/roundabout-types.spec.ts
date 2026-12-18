import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { ROAD_TYPES, createState, fundCity, generateTerrain, heightAt, roadTypeIndex, serialize, step, submit, type SimState } from "../packages/sim/src/index";
import { SEED, groundAt } from "./road-fixtures";
import { canvasShot, frames, openCity } from "./helpers";

// Issue M5.6-11 (#822), part 2: the road tool offers the three roundabout
// ring types, so a ring can be drawn by hand. Since M5.6-08 they sit under
// the tab of their width class, with no tab of their own. The city has four
// streets meeting a ring of one-lane ring pieces, built in Node, with one
// piece missing; the player opens the rings' width tab, picks the
// one-lane ring and draws the last piece with the curved mode. No signals
// or give-way signs of the old kind stand at the ring's junctions.
//
// The city is saved paused and the page holds the worker's clock
// (`?heldclock`), so the sim steps only when the spec says.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    mirror: { state: { roads: { segType: ArrayLike<number>; segFlags: ArrayLike<number> } } | null };
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(120_000);

const terrain = generateTerrain(SEED);
/** The width class of the roundabout rings, whose tab holds them. */
const RING_CLASS = ROAD_TYPES.find((t) => t.id === "roundabout1")?.class ?? "small";
/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["ROUNDABOUT_EVIDENCE_DIR"];

/** The ring's centre, on seed 2026's gentle ground where more-road-types.spec.ts draws, its centre line radius and its pieces. */
const CX = 4200;
const CZ = 2725;
/** 25 m: a piece continued from a road's end puts its control point at least `minLength` along the tangent, so a ring drawn piece by piece is no smaller. */
const R = 25;
const PIECES = 8;
/** The point at angle `t` on a circle of radius `r` round the centre, counter-clockwise seen from above (x east, z south). */
const on = (r: number, t: number) => ({ x: CX + r * Math.cos(t), z: CZ - r * Math.sin(t) });
const angle = (i: number) => (2 * Math.PI * i) / PIECES;
/** Piece `i` of the ring: from angle i to i + 1, its control point where the circle's tangents there meet. */
const piece = (i: number) => ({ from: on(R, angle(i)), to: on(R, angle(i + 1)), control: on(R / Math.cos(Math.PI / PIECES), (angle(i) + angle(i + 1)) / 2) });

let seq = 0;
/** Builds `payload` in Node, stepping until it applies, and throws on a refusal. */
function build(state: SimState, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type: "BuildRoad", payload });
  if (!result.ok) throw new Error(`fixture road ${JSON.stringify(payload)} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
}

/** Four streets meeting a one-lane ring that lacks its last piece, from angle 7/8 of the way round back to 0. */
function city(): SimState {
  const state = createState(SEED);
  fundCity(state, 1_000_000_000);
  for (let i = 0; i < PIECES - 1; i++) build(state, { ...piece(i), type: "roundabout1" });
  for (const k of [0, 2, 4, 6]) build(state, { from: on(R, angle(k)), to: on(160, angle(k)), type: "street" });
  return state;
}

async function look(page: Page, x: number, z: number, height: number, back = 0.75): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * back], [x, g, z]] as const);
  await frames(page, 4);
}

async function screenAt(page: Page, p: { x: number; z: number }): Promise<{ x: number; y: number }> {
  const h = Math.max(heightAt(terrain, p.x, p.z), terrain.waterLevel);
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [p.x, h, p.z] as const);
}

let shotNo = 0;
/** A screenshot for the pull request: the page, or the canvas alone. */
async function attach(page: Page, testInfo: TestInfo, name: string, canvasOnly = false): Promise<void> {
  const file = `${String(++shotNo).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-")}.png`;
  const path = testInfo.outputPath(file);
  // Sidewalks and street lights are a second pass a few seconds after the roads: the evidence waits for them.
  if (EVIDENCE && canvasOnly) await page.waitForTimeout(8_000);
  const png = canvasOnly ? await canvasShot(page) : await page.screenshot();
  writeFileSync(path, png);
  if (EVIDENCE) {
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(`${EVIDENCE}/${file}`, png);
  }
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/** How many live segments of type `id` the page's copy holds. */
const builtOf = (page: Page, id: string) =>
  page.evaluate((type) => {
    const r = window.cityCouncil.mirror.state?.roads;
    if (!r) return 0;
    let n = 0;
    for (let s = 0; s < r.segFlags.length; s++) if (((r.segFlags[s] ?? 0) & 1) !== 0 && r.segType[s] === type) n++;
    return n;
  }, roadTypeIndex(id));

test("the road tray offers the three roundabout rings under their width, and the last piece of a ring is drawn by hand with the one-lane ring", async ({ page }, testInfo) => {
  await openCity(page, serialize(city()), { query: "webgl&heldclock", name: "Roundabout" });
  await look(page, CX, CZ, 150);
  await page.keyboard.press("KeyR");

  await test.step("the rings sit under the tab of their width class, each one way", async () => {
    await expect(page.locator("#road-size-ring")).toHaveCount(0);
    for (const id of ["roundabout1", "roundabout2", "roundabout3"]) expect(ROAD_TYPES.find((t) => t.id === id)?.class).toBe(RING_CLASS);
    await page.locator(`#road-size-${RING_CLASS}`).click();
    for (const [id, lanes] of [
      ["roundabout1", "1 lane one way"],
      ["roundabout2", "2 lanes one way"],
      ["roundabout3", "3 lanes one way"],
    ] as const) {
      await expect(page.locator(`#road-type-${id}`)).toContainText(lanes);
    }
    await page.locator("#road-type-roundabout1").click();
    await expect(page.locator("#road-type-roundabout1")).toHaveAttribute("aria-pressed", "true");
    await page.mouse.move(640, 300);
    await frames(page, 3);
    await attach(page, testInfo, "the rings under their width tab, the one-lane ring picked");
  });

  await test.step("the last piece is drawn as a curve from the ring's open end to its start", async () => {
    // The snapping guides off, so the curve's points land where the spec puts them.
    for (const id of ["angle", "length", "grid", "lines", "offset", "cells"]) {
      const guide = page.locator(`#guide-${id}`);
      if ((await guide.getAttribute("aria-pressed")) === "true") await guide.click();
    }
    await page.keyboard.press("KeyY");
    await expect(page.locator("#draw-mode-curved")).toHaveAttribute("aria-pressed", "true");
    const last = piece(PIECES - 1);
    const start = await screenAt(page, last.from);
    await page.mouse.move(start.x, start.y, { steps: 4 });
    await frames(page, 2);
    await page.mouse.click(start.x, start.y);
    await frames(page, 2);
    // From a road's end a curve leaves in line with it; elsewhere the second click sets the direction.
    if ((await page.locator("#road-menu").getAttribute("data-step")) === "direction") {
      const control = await screenAt(page, last.control);
      await page.mouse.click(control.x, control.y);
      await frames(page, 2);
    }
    const end = await screenAt(page, last.to);
    await page.mouse.move(end.x, end.y, { steps: 8 });
    await frames(page, 3);
    const readout = page.locator("#road-readout");
    await expect(readout).toHaveAttribute("data-ok", "true");
    await expect(readout).toHaveAttribute("data-type", "roundabout1");
    await attach(page, testInfo, "the preview of the last ring piece");
    expect(await builtOf(page, "roundabout1")).toBe(PIECES - 1);
    await page.mouse.click(end.x, end.y);
    await frames(page, 2);
    await page.evaluate(() => window.cityCouncil.advance(1));
    await expect.poll(() => builtOf(page, "roundabout1")).toBe(PIECES);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.mouse.move(10, 10);
    await frames(page, 4);
  });

  await test.step("the finished ring at street and district zoom", async () => {
    await look(page, CX, CZ, 70, 1.2);
    await attach(page, testInfo, "the ring at street zoom, no signals at its four junctions", true);
    await look(page, CX, CZ, 420);
    await attach(page, testInfo, "the ring and its four streets at district zoom", true);
  });
});
