import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { createState, creditMilestones, fundCity, generateTerrain, heightAt, roadTypeIndex, serialize, step, submit, unlockMilestone, type SimState } from "../packages/sim/src/index";
import { SEED, groundAt } from "./road-fixtures";
import { frames, openCity } from "./helpers";

// Issue #930: Make interchange where the roads curve. A highway drawn with
// the Curved shape to end on another highway, close to where that one bends,
// was offered Make interchange and then refused it: the new highway had to
// run straight for its last 250 m, and the other straight through the whole
// footprint. Now the new highway's unbuilt end may curve and the ramps follow
// the other's bend, so the click drafts a trumpet and Build builds it.
//
// The city is built in Node with the sim and saved paused, and the page
// holds the worker's clock (`?heldclock`), so the sim steps only when the
// spec says.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    mirror: { state: { budget: { treasury: number }; roads: { segType: ArrayLike<number>; segFlags: ArrayLike<number> } } | null };
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};

declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(150_000);

const terrain = generateTerrain(SEED);
/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["MAKE_INTERCHANGE_EVIDENCE_DIR"];
const RAMP = roadTypeIndex("highwayRamp");
/** Where the new highway meets the standing one. */
const [X, Z] = [5500, 1500];
/** The radius of the standing highway's bend, which starts 60 m east of the junction and turns 45 degrees north. */
const R = 300;
/** Where the highway coming up from the south ends, and the new one starts. */
const START: [number, number] = [X - 20, Z + 420];

function run(state: SimState, seq: number, type: string, payload: unknown): void {
  const result = submit(state, { seq, playerId: "fixture", type, payload });
  if (!result.ok) throw new Error(`fixture ${type} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
}

/** A highway west to east through (X, Z) that bends north just past it, and a highway from the south ending 420 m short of it. */
function city(): SimState {
  const state = createState(SEED);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  const bend = { x: X + 60, z: Z };
  const k = Math.round(R * (Math.SQRT2 - 1));
  const at45 = { x: Math.round(X + 60 + R * Math.SQRT1_2), z: Math.round(Z - R * (1 - Math.SQRT1_2)) };
  run(state, 1, "BuildRoad", { from: { x: X - 1500, z: Z }, to: bend, type: "highway" });
  run(state, 2, "BuildRoad", { from: bend, control: { x: X + 60 + k, z: Z }, to: at45, type: "highway" });
  run(state, 3, "BuildRoad", { from: at45, to: { x: at45.x + 900, z: at45.z - 900 }, type: "highway" });
  run(state, 4, "BuildRoad", { from: { x: START[0], z: Z + 1500 }, to: { x: START[0], z: START[1] }, type: "highway" });
  return state;
}

async function look(page: Page, x: number, z: number, height: number, back = 0.6): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * back], [x, g, z]] as const);
  await frames(page, 4);
}

async function screenAt(page: Page, x: number, z: number): Promise<{ x: number; y: number }> {
  const h = Math.max(heightAt(terrain, x, z), terrain.waterLevel);
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, h, z] as const);
}

let shotNo = 0;
/** A screenshot for the pull request. */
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

/** Live segments of road type `type`. */
const built = (page: Page, type: number) =>
  page.evaluate((type) => {
    const r = window.cityCouncil.mirror.state?.roads;
    if (!r) return 0;
    let n = 0;
    for (let s = 0; s < r.segFlags.length; s++) if (((r.segFlags[s] ?? 0) & 1) !== 0 && r.segType[s] === type) n++;
    return n;
  }, type);

test("a curved highway drawn to end on another near its bend takes Make interchange, and the trumpet follows the bend", async ({ page }, testInfo) => {
  await openCity(page, serialize(city()), { query: "webgl&heldclock", name: "Make interchange on curves" });
  await look(page, X + 40, Z + 330, 1100);

  await page.keyboard.press("KeyR");
  await page.keyboard.press("KeyJ");
  await page.keyboard.press("KeyY");
  await expect(page.locator("#road-type-highway")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#draw-mode-curved")).toHaveAttribute("aria-pressed", "true");
  // From the southern highway's end, carrying on its line north, then curving east onto the bending highway.
  const a = await screenAt(page, ...START);
  const d = await screenAt(page, START[0], START[1] - 200);
  const b = await screenAt(page, X, Z);
  expect(a.y).toBeLessThan(560);
  await page.mouse.click(a.x, a.y);
  await page.mouse.move(d.x, d.y, { steps: 4 });
  await page.mouse.click(d.x, d.y);
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await frames(page, 3);
  await expect(page.locator("#road-reason")).toContainText("Two highways may not meet at one level");
  await expect(page.locator("#road-make-interchange")).toBeVisible();
  await attach(page, testInfo, "a curved highway drawn to end on a bending one: Make interchange offered");

  await page.mouse.click(b.x, b.y);
  await frames(page, 3);
  await page.mouse.move(10, 10);
  await frames(page, 3);
  await attach(page, testInfo, "after the click");
  const draft = page.locator("#interchange-draft");
  await expect(draft).toHaveAttribute("data-ok", "true");
  await expect(draft).toHaveAttribute("data-current", "true");
  await expect(draft).toHaveAttribute("data-template", "trumpet");
  await expect(page.locator(".interchange-template")).toHaveText(["Trumpet", "Directional T"]);

  // The directional T fits too.
  await page.locator(".interchange-template", { hasText: "Directional T" }).click();
  await expect(draft).toHaveAttribute("data-template", "directionalT");
  await expect(draft).toHaveAttribute("data-current", "true");
  await page.mouse.move(10, 10);
  await frames(page, 3);
  await attach(page, testInfo, "the directional T drafted along the bend");
  await page.locator(".interchange-template", { hasText: "Trumpet" }).click();
  await expect(draft).toHaveAttribute("data-template", "trumpet");
  await expect(draft).toHaveAttribute("data-current", "true");

  await page.locator("#interchange-build").click();
  await expect
    .poll(async () => {
      await page.evaluate(() => window.cityCouncil.advance(1));
      return built(page, RAMP);
    })
    .toBeGreaterThanOrEqual(4);
  await page.keyboard.press("Escape");
  await page.mouse.move(10, 10);
  await look(page, X + 60, Z + 120, 1100);
  await frames(page, 6);
  await attach(page, testInfo, "the trumpet built along the bend");
  await look(page, X + 120, Z + 60, 450);
  await frames(page, 6);
  await attach(page, testInfo, "the trumpet built, at street zoom");
});

// Issue #964: a raised highway curving gently over a straight street. The
// interchange tool refused the crossing for a highway not straight for 351 m;
// now the diamond's ramps follow the curve.

/** The curved stretch's control point is this far south of its chord, so the curve passes half that south of it at the street. */
const SAG = 300;

/** A raised highway west to east, curving south between X - 500 and X + 500, over a street north to south along X. */
function crossingCity(): SimState {
  const state = createState(SEED);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  run(state, 1, "BuildRoad", { from: { x: X - 900, z: Z }, to: { x: X - 500, z: Z }, type: "highway", level: "ground", toLevel: "elevated1" });
  run(state, 2, "BuildRoad", { from: { x: X - 500, z: Z }, control: { x: X, z: Z + SAG }, to: { x: X + 500, z: Z }, type: "highway", level: "elevated1", toLevel: "elevated1" });
  run(state, 3, "BuildRoad", { from: { x: X + 500, z: Z }, to: { x: X + 900, z: Z }, type: "highway", level: "elevated1", toLevel: "ground" });
  run(state, 4, "BuildRoad", { from: { x: X, z: Z - 500 }, to: { x: X, z: Z + 800 }, type: "street" });
  return state;
}

/** The curved stretch's z at x. */
const curveZ = (x: number) => {
  const t = (x - (X - 500)) / 1000;
  return Z + 2 * t * (1 - t) * SAG;
};

test("a raised highway curving gently over a street takes a diamond whose ramps follow the curve (#964)", async ({ page }, testInfo) => {
  await openCity(page, serialize(crossingCity()), { query: "webgl&heldclock", name: "Diamond on a curve" });
  const at = { x: X, z: Z + SAG / 2 };
  await look(page, at.x, at.z, 1100);
  await page.keyboard.press("Shift+KeyI");
  await expect(page.locator("#interchange-tool")).toHaveAttribute("aria-pressed", "true");
  const p = await screenAt(page, at.x, at.z);
  await page.mouse.move(p.x - 30, p.y - 30);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await frames(page, 3);
  await attach(page, testInfo, "hovering where the curved highway crosses the street");
  await expect(page.locator("#interchange-readout")).toHaveAttribute("data-kind", "draft");
  await expect(page.locator("#interchange-readout")).toHaveAttribute("data-template", "diamond");

  await page.mouse.click(p.x, p.y);
  const draft = page.locator("#interchange-draft");
  await expect(draft).toHaveAttribute("data-ok", "true");
  await expect(draft).toHaveAttribute("data-current", "true");
  await expect(draft).toHaveAttribute("data-template", "diamond");
  // The leave handle sits on the curve, where the ramp leaves it, and the land handle on the street.
  const handles = await page.evaluate(() => JSON.parse(document.body.dataset["interchangeHandles"] ?? "[]") as { which: string; x: number; z: number }[]);
  const leave = handles.find((h) => h.which === "leave");
  const land = handles.find((h) => h.which === "land");
  expect(leave && Math.abs(leave.z - curveZ(leave.x))).toBeLessThan(3);
  expect(land && Math.abs(land.x - X)).toBeLessThan(3);
  await page.mouse.move(10, 10);
  await frames(page, 3);
  await attach(page, testInfo, "the diamond drafted along the curve");

  await page.locator("#interchange-build").click();
  await expect
    .poll(async () => {
      await page.evaluate(() => window.cityCouncil.advance(1));
      return built(page, RAMP);
    })
    .toBeGreaterThanOrEqual(4);
  await page.keyboard.press("Escape");
  await page.mouse.move(10, 10);
  await look(page, at.x, at.z, 1100);
  await frames(page, 6);
  await attach(page, testInfo, "the diamond built along the curve");
  await look(page, at.x + 80, at.z + 40, 450);
  await frames(page, 6);
  await attach(page, testInfo, "the diamond built, at street zoom");
});

// Issue #968: Artur drew a raised highway to end on another right where that
// one turns. The road tool offered Make interchange, and the click refused it:
// the through highway's two pieces meet at a small corner at the junction, and
// a corner read as a curve of 0 m. Now joints are rounded off, and the offer
// shows only where an interchange fits.

/** Raised highways: one west to east that turns 15 degrees north at (X, Z) and curves on north east, and one from the south ending short of it. */
function cornerCity(corner: "gentle" | "sharp"): SimState {
  const state = createState(SEED);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  const level = "elevated1";
  run(state, 1, "BuildRoad", { from: { x: X - 900, z: Z }, to: { x: X - 500, z: Z }, type: "highway", level: "ground", toLevel: level });
  run(state, 2, "BuildRoad", { from: { x: X - 500, z: Z }, to: { x: X, z: Z }, type: "highway", level, toLevel: level });
  if (corner === "gentle") {
    run(state, 3, "BuildRoad", { from: { x: X, z: Z }, control: { x: X + 193, z: Z - 52 }, to: { x: X + 330, z: Z - 190 }, type: "highway", level, toLevel: level });
    run(state, 4, "BuildRoad", { from: { x: X + 330, z: Z - 190 }, to: { x: X + 700, z: Z - 560 }, type: "highway", level, toLevel: level });
  } else run(state, 3, "BuildRoad", { from: { x: X, z: Z }, to: { x: X + 500, z: Z - 400 }, type: "highway", level, toLevel: level });
  run(state, 5, "BuildRoad", { from: { x: X + 30, z: Z + 1300 }, to: { x: X + 30, z: Z + 900 }, type: "highway", level: "ground", toLevel: level });
  run(state, 6, "BuildRoad", { from: { x: X + 30, z: Z + 900 }, to: { x: X + 30, z: Z + 450 }, type: "highway", level, toLevel: level });
  return state;
}

/** Draws a straight raised highway from the southern highway's end to (X, Z), and leaves the pointer resting on (X, Z). */
async function drawToJunction(page: Page): Promise<{ x: number; y: number }> {
  await page.keyboard.press("KeyR");
  await page.keyboard.press("KeyJ");
  await page.keyboard.press("KeyT");
  await page.keyboard.press("Digit5");
  await expect(page.locator("#road-type-highway")).toHaveAttribute("aria-pressed", "true");
  const a = await screenAt(page, X + 30, Z + 450);
  expect(a.y).toBeLessThan(530);
  const b = await screenAt(page, X, Z);
  await page.mouse.click(a.x, a.y);
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await frames(page, 3);
  return b;
}

test("a raised highway drawn to end where another turns a corner takes Make interchange, and the offer shows only where one fits (#968)", async ({ page }, testInfo) => {
  await openCity(page, serialize(cornerCity("gentle")), { query: "webgl&heldclock", name: "Make interchange at a corner" });
  await look(page, X, Z + 300, 1100);
  const b = await drawToJunction(page);
  await attach(page, testInfo, "drawn to end where the other highway turns: Make interchange offered");
  await expect(page.locator("#road-make-interchange")).toBeVisible();
  await page.mouse.click(b.x, b.y);
  const draft = page.locator("#interchange-draft");
  await expect(draft).toHaveAttribute("data-ok", "true");
  await expect(draft).toHaveAttribute("data-current", "true");
  await page.mouse.move(10, 10);
  await frames(page, 3);
  await attach(page, testInfo, "the interchange drafted at the corner");
  await page.locator("#interchange-build").click();
  await expect
    .poll(async () => {
      await page.evaluate(() => window.cityCouncil.advance(1));
      return built(page, RAMP);
    })
    .toBeGreaterThanOrEqual(4);
  await page.keyboard.press("Escape");
  await page.mouse.move(10, 10);
  await look(page, X, Z + 100, 1100);
  await frames(page, 6);
  await attach(page, testInfo, "built at the corner");
});

test("where no interchange fits, the road tool says why instead of offering one (#968)", async ({ page }, testInfo) => {
  await openCity(page, serialize(cornerCity("sharp")), { query: "webgl&heldclock", name: "No interchange at a sharp corner" });
  await look(page, X, Z + 300, 1100);
  await drawToJunction(page);
  await attach(page, testInfo, "drawn to end at a 39 degree corner: no offer, the reason instead");
  await expect(page.locator("#road-no-interchange")).toContainText("No interchange fits here: The through highway turns a corner of more than 30 degrees");
  await expect(page.locator("#road-make-interchange")).toHaveCount(0);
});
