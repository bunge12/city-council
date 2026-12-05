import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import {
  LEVEL_ELEVATED_1,
  LEVEL_GROUND,
  LEVEL_TUNNEL,
  ROAD_LEVELS,
  createState,
  creditMilestones,
  fundCity,
  generateTerrain,
  heightAt,
  roadTypeIndex,
  serialize,
  unlockMilestone,
  type SimState,
} from "../packages/sim/src/index";
import { SEED, buildRoads, groundAt } from "./road-fixtures";
import { MENU_SHIFT } from "./dock";
import { frames, openCity } from "./helpers";

// Issue M5-08: raise, lower and ramps in the road tool. 5 raises the road
// being drawn a level and 4 lowers it. A highway drawn from the ground and
// raised part way climbs on a ramp, passes over a street on its deck, and
// is lowered to come down on a ramp onto the street on the far side. Each
// segment's price, as the readout shows it, is what the sim charges. Then,
// with the Plan switch on, a street lowered part way goes down into a
// tunnel, and the plan holds it at the tunnel level.
//
// The city is built in Node with the sim and saved paused, and the page
// holds the worker's clock (`?heldclock`), so the sim steps only when the
// spec says and nothing moves between the readout and the charge.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    mirror: {
      state: {
        log: { type: string }[];
        logSpent: number[];
        roads: { segType: ArrayLike<number>; segFlags: ArrayLike<number>; segLevelA: ArrayLike<number>; segLevelB: ArrayLike<number> };
        plans: { itemPlan: ArrayLike<number>; itemKind: ArrayLike<number>; itemLevelA: ArrayLike<number>; itemLevelB: ArrayLike<number> } | null;
      } | null;
    };
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(180_000);

const terrain = generateTerrain(SEED);
/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["RAISE_LOWER_EVIDENCE_DIR"];
const HIGHWAY = roadTypeIndex("highway");

// Seed 2026's ground near z 2800 is gentle enough for a highway's 13% grade.
/** The street the highway passes over, and the one on the far side its ramp comes down onto, both running north to south. */
const OVER_X = 4300;
const FAR_X = 4500;
/** The highway's line, and where it is raised, runs on its deck and is lowered again. */
const Z = 2800;
const START: [number, number] = [4000, Z];
const RAISED: [number, number] = [4200, Z];
const LOWERED: [number, number] = [4380, Z];
const LANDS: [number, number] = [FAR_X, Z];
/** The tunnel's line: down from the ground at its mouth, then on under the street the highway passes over. */
const TUNNEL_Z = 3000;
const MOUTH: [number, number] = [4100, TUNNEL_Z];
const DOWN: [number, number] = [4220, TUNNEL_Z];
const UNDER: [number, number] = [4400, TUNNEL_Z];

function city(): SimState {
  const state = createState(SEED);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  buildRoads(state, [
    [[OVER_X, 2700], [OVER_X, 3100], "street"],
    [[FAR_X, 2700], [FAR_X, 2900], "street"],
  ]);
  return state;
}

/** Looks at (x, z) from `height` metres up, `back` times as far to the south as up and `side` times as far to the east. */
async function look(page: Page, x: number, z: number, height: number, back = 0.75, side = 0): Promise<void> {
  const g = groundAt(x, z);
  // The road menu covers the bottom middle of the screen, so the view sits further back and the work area higher up.
  const shift = height * MENU_SHIFT;
  await page.evaluate(
    async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t),
    [
      [x + height * side, g + height, z + height * back + shift],
      [x, g, z + shift],
    ] as const,
  );
  await frames(page, 4);
}

async function screenAt(page: Page, x: number, z: number): Promise<{ x: number; y: number }> {
  const h = Math.max(heightAt(terrain, x, z), terrain.waterLevel);
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, h, z] as const);
}

async function hover(page: Page, [x, z]: [number, number]): Promise<void> {
  const p = await screenAt(page, x, z);
  await page.mouse.move(p.x, p.y, { steps: 6 });
  await frames(page, 3);
}

async function click(page: Page, at: [number, number]): Promise<void> {
  await hover(page, at);
  const p = await screenAt(page, ...at);
  await page.mouse.click(p.x, p.y);
  await frames(page, 2);
}

const logLength = (page: Page) => page.evaluate(() => window.cityCouncil.mirror.state?.log.length ?? 0);
const lastSpent = (page: Page) => page.evaluate(() => window.cityCouncil.mirror.state?.logSpent.at(-1) ?? NaN);

/** Each live highway segment's levels at A and B. */
const highwayLevels = (page: Page) =>
  page.evaluate((type) => {
    const r = window.cityCouncil.mirror.state?.roads;
    const out: [number, number][] = [];
    if (!r) return out;
    for (let s = 0; s < r.segFlags.length; s++) if (((r.segFlags[s] ?? 0) & 1) !== 0 && r.segType[s] === type) out.push([r.segLevelA[s] ?? 0, r.segLevelB[s] ?? 0]);
    return out;
  }, HIGHWAY);

/** Each planned road's levels at its start and end. */
const plannedLevels = (page: Page) =>
  page.evaluate(() => {
    const p = window.cityCouncil.mirror.state?.plans;
    const out: [number, number][] = [];
    if (!p) return out;
    for (let id = 0; id < p.itemPlan.length; id++) if ((p.itemPlan[id] ?? -1) >= 0) out.push([p.itemLevelA[id] ?? 0, p.itemLevelB[id] ?? 0]);
    return out;
  });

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

/**
 * Places the end the pointer is at and has the sim build it, then checks
 * the charge is the price the readout showed.
 */
async function buildAt(page: Page, at: [number, number]): Promise<void> {
  const readout = page.locator("#road-readout");
  await hover(page, at);
  await expect(readout).toHaveAttribute("data-ok", "true");
  const price = Number(await readout.getAttribute("data-price"));
  expect(price).toBeGreaterThan(0);
  const logged = await logLength(page);
  await click(page, at);
  await page.evaluate(() => window.cityCouncil.advance(1));
  await expect.poll(() => logLength(page)).toBe(logged + 1);
  expect(await lastSpent(page)).toBe(price);
}

test("a highway raised part way climbs on a ramp, passes over a street and comes down on a ramp onto the far street at the price shown, and a tunnel goes into a plan at its level", async ({
  page,
}, testInfo) => {
  await openCity(page, serialize(city()), { query: "webgl&heldclock", name: "Raise and lower" });
  const readout = page.locator("#road-readout");
  const level = page.locator("#road-level");
  // The outside connections' stubs are highways on the ground already.
  const stubs = await highwayLevels(page);

  await test.step("the road tool lists the level keys, and they step the level shown", async () => {
    await expect(page.locator("#road-tool")).toHaveAttribute("title", /5 raises it a level and 4 lowers it/);
    await page.keyboard.press("Backquote");
    await expect(page.locator("#shortcut-list")).toContainText("lower the road being drawn a level");
    await expect(page.locator("#shortcut-list")).toContainText("raise the road being drawn a level");
    await page.keyboard.press("Backquote");
    await page.keyboard.press("KeyR");
    await page.keyboard.press("KeyJ");
    await expect(page.locator("#road-type-highway")).toHaveAttribute("aria-pressed", "true");
    await expect(level).toHaveAttribute("data-level", "ground");
    // Going down into a tunnel opens the underground view, and coming back up closes it.
    const view = page.locator("#underground-view");
    for (const [key, want, underground] of [
      ["Digit5", "elevated1", false],
      ["Digit5", "elevated2", false],
      ["Digit5", "elevated2", false],
      ["Digit4", "elevated1", false],
      ["Digit4", "ground", false],
      ["Digit4", "tunnel", true],
      ["Digit4", "tunnel", true],
      ["Digit5", "ground", false],
    ] as const) {
      await page.keyboard.press(key);
      await expect(level).toHaveAttribute("data-level", want);
      await expect(view).toHaveAttribute("aria-pressed", String(underground));
    }
    await attach(page, testInfo, "the level keys in the road menu", page.locator("#road-menu"), 12);
  });

  await test.step("drawn from the ground and raised part way, the highway climbs on a ramp, with its pillars and the marks where the ramp starts and lands", async () => {
    // Low from the south-east, so the deck stands up off the ground.
    await look(page, 4120, Z, 170, 1.5, 0.9);
    await page.keyboard.press("KeyU");
    await click(page, START);
    await page.keyboard.press("Digit5");
    await hover(page, RAISED);
    await expect(readout).toHaveAttribute("data-ok", "true");
    await expect(readout).toHaveAttribute("data-level-from", String(LEVEL_GROUND));
    await expect(readout).toHaveAttribute("data-level-to", String(LEVEL_ELEVATED_1));
    await expect(page.locator("#road-height")).toHaveAttribute("data-height", String(ROAD_LEVELS.elevated1));
    await expect(page.locator("#road-height")).toHaveText(`Elevated 1, ${ROAD_LEVELS.elevated1} m above the ground`);
    await expect(page.locator("#road-ramp")).toHaveText(/^Ramp \d+ m at 13%$/);
    await attach(page, testInfo, "a highway ramp up with its start and landing marks and its pillars");
    await buildAt(page, RAISED);
  });

  await test.step("on its deck it passes over the street with no junction, standing on pillars", async () => {
    // The camera moves on with the road; the pointer then places the end anew.
    await look(page, 4290, Z, 170, 1.5, 0.9);
    await hover(page, LOWERED);
    await expect(readout).toHaveAttribute("data-ok", "true");
    await expect(readout).toHaveAttribute("data-level-to", String(LEVEL_ELEVATED_1));
    await expect(page.locator("#road-ramp")).toHaveCount(0);
    // It joins the deck it carries on from, and crosses the street below with no junction.
    await expect(page.locator(".road-readout .junctions")).toHaveText("1 junction");
    await attach(page, testInfo, "the raised highway's preview over the street, on pillars");
    await buildAt(page, LOWERED);
  });

  await test.step("lowered, it comes down on a ramp onto the street on the far side", async () => {
    await page.keyboard.press("Digit4");
    await look(page, 4420, Z, 170, 1.5, 0.6);
    await hover(page, LANDS);
    await expect(readout).toHaveAttribute("data-level-from", String(LEVEL_ELEVATED_1));
    await expect(readout).toHaveAttribute("data-level-to", String(LEVEL_GROUND));
    await expect(page.locator("#road-ramp")).toHaveText(/^Ramp \d+ m at 13%$/);
    await attach(page, testInfo, "the ramp down onto the far street, with its start and landing marks");
    await buildAt(page, LANDS);
    await page.keyboard.press("Escape");
    // Two ramps, the deck between them, and the stretch on the ground at the far street.
    const byLevels = (a: [number, number], b: [number, number]) => a[0] - b[0] || a[1] - b[1];
    expect((await highwayLevels(page)).sort(byLevels)).toEqual(
      (
        [
        ...stubs,
        [LEVEL_GROUND, LEVEL_ELEVATED_1],
        [LEVEL_ELEVATED_1, LEVEL_ELEVATED_1],
        [LEVEL_ELEVATED_1, LEVEL_ELEVATED_1],
        [LEVEL_ELEVATED_1, LEVEL_GROUND],
          [LEVEL_GROUND, LEVEL_GROUND],
        ] as [number, number][]
      ).sort(byLevels),
    );
    await page.mouse.move(10, 10);
    await look(page, 4300, Z, 90, 1.4, 1.1);
    await attach(page, testInfo, "the highway built over the street and down onto the far one");
  });

  await test.step("a ramp too short for its change of level is refused with the sim's reason", async () => {
    await look(page, 4230, TUNNEL_Z, 190, 1.5, 0.9);
    await page.keyboard.press("KeyZ");
    await page.keyboard.press("KeyT");
    await expect(level).toHaveAttribute("data-level", "ground");
    await click(page, MOUTH);
    await page.keyboard.press("Digit4");
    await hover(page, [MOUTH[0] + 24, TUNNEL_Z]);
    await expect(readout).toHaveAttribute("data-ok", "false");
    await expect(page.locator("#road-reason")).toHaveText(/^Too short for its ramp: a street needs at least \d+ m to go from the ground to a tunnel/);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Digit5");
  });

  await test.step("with the Plan switch on, a street lowered part way goes down into a tunnel, drawn as a dashed outline with its mouth, and the plan holds it at the tunnel level", async () => {
    await page.keyboard.press("KeyF");
    await page.keyboard.press("KeyU");
    await expect(level).toHaveAttribute("data-level", "ground");
    await click(page, MOUTH);
    await page.keyboard.press("Digit4");
    await expect(page.locator("#underground-view")).toHaveAttribute("aria-pressed", "true");
    await hover(page, DOWN);
    await expect(readout).toHaveAttribute("data-ok", "true");
    await expect(readout).toHaveAttribute("data-level-to", String(LEVEL_TUNNEL));
    await expect(page.locator("#road-height")).toHaveText(`Tunnel, ${-ROAD_LEVELS.tunnel} m below the ground`);
    await attach(page, testInfo, "a street going down into a tunnel, with its mouth and dashed outline, in the underground view the lowering opened");
    // The first click makes the plan and then adds the road to it, each a command the held clock has to step.
    const planned = async (n: number) => {
      await expect
        .poll(async () => {
          await page.evaluate(() => window.cityCouncil.advance(1));
          return (await plannedLevels(page)).length;
        })
        .toBe(n);
    };
    await click(page, DOWN);
    await planned(1);
    // On under the street the highway passes over, in the tunnel.
    await look(page, 4280, TUNNEL_Z, 190, 1.5, 0.5);
    await hover(page, UNDER);
    await expect(readout).toHaveAttribute("data-ok", "true");
    await expect(readout).toHaveAttribute("data-level-from", String(LEVEL_TUNNEL));
    await expect(readout).toHaveAttribute("data-level-to", String(LEVEL_TUNNEL));
    await expect(page.locator(".road-readout .junctions")).toHaveCount(0);
    await attach(page, testInfo, "a tunnel under the street, drawn as a dashed outline");
    await click(page, UNDER);
    await planned(2);
    await page.keyboard.press("Escape");
    expect(await plannedLevels(page)).toEqual([
      [LEVEL_GROUND, LEVEL_TUNNEL],
      [LEVEL_TUNNEL, LEVEL_TUNNEL],
    ]);
  });
});
