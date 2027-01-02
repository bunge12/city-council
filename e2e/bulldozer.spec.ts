import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { BUILDING_TYPES, POPS_BALANCE, SEG_FIXED, cellAt, createState, creditMilestones, fundCity, generateTerrain, heightAt, step, submit, syncCells, type SimState } from "../packages/sim/src/index";
import { addBuilding } from "../packages/sim/src/buildings/buildings";
import { addPop } from "../packages/sim/src/pops/pops";
import { lotProblem } from "../packages/sim/src/buildings/where";
import { finishConstruction } from "./building-fixtures";
import { SEED, buildRoads, groundAt } from "./road-fixtures";
import { frames, openCity } from "./helpers";
import { placeStation } from "../packages/client/test/bus-town";

// Issue 116: the bulldozer, a tool of its own. B turns it on, R the road
// tool, Page Up and Page Down tilt. Whatever is under the pointer lights up
// with a price tag above it, and a click removes it: a road with the houses
// on its cells, or a house alone, at once and with no undo. A drag takes
// every thing of the kind it starts on. Where a building and a road are
// both under the pointer the building wins, and a filter lets a drag along
// a road pass over the houses. An outside connection cannot be removed.
//
// The city is built in Node with the sim and imported as a city file: a
// street running east from (4200, 4600) with a house on every two cells of
// its north side, two people living in each of its room for three, and a
// second street north of the houses, along z = 4480, with nothing on it.
// The tags count the people living there, whom a click displaces (M3-12),
// not the room.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    sendCommand(type: string, payload: unknown): Promise<{ ok: boolean }>;
    mirror: { state: { stops: { flags: Uint8Array; seg: Int32Array }; buildings: { flags: Uint8Array; firstPlace: Int32Array }; log: { type: string; payload: unknown }[]; logSpent: number[]; roads: { segFlags: Uint8Array; segA: Int32Array; segB: Int32Array; nodeX: Float64Array; nodeZ: Float64Array } } | null };
    advance(steps: number): Promise<number>;
    view: Promise<{ buildingTop(id: number): { x: number; y: number; z: number } | null; stopPlace(id: number): { pieces: { kind: string; x: number; y: number; z: number }[] } | null }>;
    camera: Promise<{
      rig: { setPose(position: Vec3, target: Vec3): void };
      project(x: number, y: number, z: number): { x: number; y: number };
      pickSegmentAt(sx: number, sy: number): number;
      pickBuildingAt(sx: number, sy: number): number;
      pickStopAt(sx: number, sy: number): number;
    }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(240_000);

const terrain = generateTerrain(SEED);
const CELL = 8;
/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["BULLDOZER_EVIDENCE_DIR"];

const cellCentre = (p: number, k: number): [number, number] => [4200 + CELL * p + CELL / 2, 4594 - CELL * k - CELL / 2];

/** The street with houses two cells wide and four deep along its north side, and an empty street behind them. */
function houseCity(): { state: SimState; houses: number } {
  const state = createState(SEED);
  buildRoads(state, [
    [[4200, 4600], [4392, 4600], "street"],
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
    const home = addBuilding(state, { ...lot, type, residents: 3, variant: p * 7 });
    // Two people in a house with room for three, so a count of the people living there differs from the room (M3-12).
    // Newcomers in their grace, so the residential bar does not send them away while the test runs (#361).
    addPop(state, { home, size: 2, education: 1, wealth: 1, children: 0, satisfaction: 100, graceDays: POPS_BALANCE.newcomer.graceDays });
    houses++;
  }
  finishConstruction(state);
  return { state, houses };
}

/** Looks at (x, z) from `height` up, from the south, or from the north with `fromNorth`. */
async function look(page: Page, x: number, z: number, height: number, fromNorth = false): Promise<void> {
  const g = groundAt(x, z);
  const back = fromNorth ? -height * 0.9 : height * 0.75;
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + back], [x, g, z]] as const);
  await page.waitForFunction(() => document.body.dataset["buildingsPending"] === "0" && document.body.dataset["buildingsSettled"] === "true", null, { timeout: 60_000 });
  await frames(page, 4);
}

async function screenAt(page: Page, x: number, z: number, y?: number): Promise<{ x: number; y: number }> {
  const h = y ?? Math.max(heightAt(terrain, x, z), terrain.waterLevel);
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, h, z] as const);
}

async function moveTo(page: Page, x: number, z: number): Promise<void> {
  const p = await screenAt(page, x, z);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await frames(page, 3);
}

/** Moves the pointer to the top of building `id` as drawn. */
async function moveToTop(page: Page, id: number): Promise<{ x: number; y: number }> {
  const top = await page.evaluate(async (id) => (await window.cityCouncil.view).buildingTop(id), id);
  if (!top) throw new Error(`building ${id} is not drawn`);
  // A little under the roof's top, onto the building.
  const p = await screenAt(page, top.x, top.z, top.y - 1);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await frames(page, 3);
  return p;
}

/** Sets the game speed by command, as the speed buttons do, and waits for the top bar to show it. */
async function setSpeed(page: Page, speed: number): Promise<void> {
  expect(await page.evaluate((s) => window.cityCouncil.sendCommand("SetSpeed", { speed: s }), speed)).toEqual({ ok: true });
  await expect(page.locator("#sim-speed")).toHaveText(speed === 0 ? "paused" : `${speed}x`);
}

async function away(page: Page): Promise<void> {
  await page.mouse.move(640, 20);
  await frames(page, 4);
}

/** Live buildings, west to east. */
async function live(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const b = window.cityCouncil.mirror.state?.buildings;
    if (!b) return [];
    return Array.from(b.flags.keys())
      .filter((id) => ((b.flags[id] ?? 0) & 1) !== 0)
      .sort((p, q) => (b.firstPlace[p] ?? 0) - (b.firstPlace[q] ?? 0));
  });
}

/** The building ids each `BulldozeBuilding` in the log from entry `from` on named. */
async function bulldozedFrom(page: Page, from: number): Promise<number[][]> {
  return page.evaluate(
    (from) =>
      (window.cityCouncil.mirror.state?.log ?? [])
        .slice(from)
        .filter((e) => e.type === "BulldozeBuilding")
        .map((e) => (e.payload as { buildings: { id: number }[] }).buildings.map((b) => b.id)),
    from,
  );
}

async function logTypes(page: Page): Promise<string[]> {
  return page.evaluate(() => window.cityCouncil.mirror.state?.log.map((e) => e.type) ?? []);
}

/** Live road segments with an end on z = `z`. */
async function roadsOn(page: Page, z: number): Promise<number[]> {
  return page.evaluate((z) => {
    const r = window.cityCouncil.mirror.state?.roads;
    if (!r) return [];
    return Array.from(r.segFlags.keys()).filter((s) => ((r.segFlags[s] ?? 0) & 1) !== 0 && r.nodeZ[r.segA[s] ?? 0] === z && r.nodeZ[r.segB[s] ?? 0] === z);
  }, z);
}

const target = (page: Page) => page.evaluate(() => document.body.dataset["bulldozeTarget"] ?? "");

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

test("the bulldozer: its own tool, a price tag on what it picks, clicks and drags of roads and houses", async ({ page }, testInfo) => {
  const { state, houses } = houseCity();
  expect(houses).toBeGreaterThan(8);
  await openCity(page, state, { name: "Houses" });
  await look(page, 4296, 4570, 220);
  const tag = page.locator("#bulldoze-tag");

  await test.step("B turns the bulldozer on: its own dock button, no menu of its own, and the road menu is gone", async () => {
    await expect(page.locator("#bulldoze-tool")).toBeVisible();
    await page.keyboard.press("KeyB");
    await expect(page.locator("#bulldoze-tool")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#road-menu")).toHaveCount(0);
    await expect(page.locator("#bulldoze-menu")).toHaveCount(0);
    await away(page);
    await attach(page, testInfo, "the bulldozer on");
  });

  await test.step("hovering the street shows its price and the houses it takes, and marks them", async () => {
    // Shift takes the whole road (issue 86); without it the bulldozer takes a stretch.
    await page.keyboard.down("Shift");
    await moveTo(page, 4380, 4600);
    await expect(tag).toHaveAttribute("data-kind", "road");
    await expect(tag).toHaveAttribute("data-ok", "true");
    await expect(tag.locator(".what")).toHaveText("Bulldoze this road");
    // The road's demolition less its refund, plus the houses on it at their eminent domain price (M4-09).
    await expect(tag.locator("tr.line-road th")).toHaveText("Road demolition, 192 m");
    await expect(page.locator("#bulldoze-cost")).toHaveText(/^\$[\d.]+M$/);
    await expect(page.locator("#bulldoze-clears")).toHaveText(`Takes ${houses} buildings, ${houses * 2} residents`);
    await expect(tag).toHaveAttribute("data-buildings", String(houses));
    await attach(page, testInfo, "a road's price tag, and the houses it takes marked");
  });

  const all = await live(page);
  const [first, second, third, fourth] = all;
  if (first === undefined || second === undefined || third === undefined || fourth === undefined) throw new Error("too few houses");

  await test.step("hovering a house shows its readout, a price line and that it cannot be undone", async () => {
    await moveToTop(page, fourth);
    expect(await target(page)).toBe(`building:${fourth}`);
    await expect(tag).toHaveAttribute("data-kind", "building");
    await expect(tag).toHaveAttribute("data-undoable", "false");
    await expect(tag.locator(".what")).toHaveText("Single family home");
    await expect(tag.locator(".detail")).toHaveText(/^Residential R1 \(2 × 4 lot\) · 2\/3 residents$/);
    await expect(tag).toHaveAttribute("data-residents", "2");
    // The eminent domain price for an occupied house (M4-09): its value, its residents' relocation and the premium.
    expect(Number(await tag.getAttribute("data-cost"))).toBeGreaterThan(100_000);
    await expect(page.locator("#bulldoze-cost")).toHaveText(/^\$\d+(\.\d)?K$/);
    await expect(page.locator("#bulldoze-no-undo")).toHaveText("Can't be undone");
    await attach(page, testInfo, "a house's price tag");
  });

  await test.step("a click on a house removes it at once, with no dialog, in one log entry, charged the tag's price", async () => {
    // Paused, so nobody moves in or out between the tag and the charge: a paused step still applies the click.
    await setSpeed(page, 0);
    const log = (await logTypes(page)).length;
    await frames(page, 2);
    const price = Number(await tag.getAttribute("data-cost"));
    await page.mouse.down();
    await page.mouse.up();
    // The grower may build on the free lot at once, so the log says what went.
    await expect.poll(async () => bulldozedFrom(page, log), { timeout: 30_000 }).toEqual([[fourth]]);
    expect((await logTypes(page)).slice(log)).toEqual(["BulldozeBuilding"]);
    expect(await page.evaluate((at) => window.cityCouncil.mirror.state?.logSpent[at], log)).toBe(price);
    await setSpeed(page, 1);
    await away(page);
    await attach(page, testInfo, "the house is gone, one log entry");
  });

  await test.step("a drag over three houses removes them and leaves the street, in one log entry", async () => {
    const log = (await logTypes(page)).length;
    const roads = await roadsOn(page, 4600);
    const a = await moveToTop(page, first);
    const topC = await page.evaluate(async (id) => (await window.cityCouncil.view).buildingTop(id), third);
    if (!topC) throw new Error("third house not drawn");
    const c = await screenAt(page, topC.x, topC.z, topC.y - 1);
    await page.mouse.down();
    await page.mouse.move((a.x + c.x) / 2, (a.y + c.y) / 2, { steps: 15 });
    await page.mouse.move(c.x, c.y, { steps: 15 });
    await frames(page, 3);
    await expect(tag).toHaveAttribute("data-ids", [first, second, third].join(","));
    await expect(tag.locator(".what")).toHaveText("Bulldoze 3 buildings, 6 residents");
    await attach(page, testInfo, "a drag over three houses, one tag with the total");
    await page.mouse.up();
    await expect.poll(async () => bulldozedFrom(page, log), { timeout: 30_000 }).toEqual([[first, second, third]]);
    expect((await logTypes(page)).slice(log)).toEqual(["BulldozeBuilding"]);
    expect(await roadsOn(page, 4600)).toEqual(roads);
    await away(page);
    await attach(page, testInfo, "three houses gone, the street stays");
  });

  await test.step("from behind the houses, where a house covers the street on screen, the house is picked", async () => {
    await look(page, 4340, 4600, 60, true);
    // Look for a screen point that is over a house and inside the street's pick radius at once.
    const found = await page.evaluate(async () => {
      const cam = await window.cityCouncil.camera;
      let buildings = 0;
      let roads = 0;
      for (let y = 60; y < 780; y += 3) {
        for (let x = 60; x < 1220; x += 4) {
          const b = cam.pickBuildingAt(x, y);
          const r = cam.pickSegmentAt(x, y);
          if (b !== -1) buildings++;
          if (r !== -1) roads++;
          if (b !== -1 && r !== -1) return { at: { x, y }, house: b, buildings, roads };
        }
      }
      return { at: null, house: -1, buildings, roads };
    });
    expect(found.at, `points over a building: ${found.buildings}, over a road: ${found.roads}`).not.toBeNull();
    if (!found.at) return;
    await page.mouse.move(found.at.x, found.at.y, { steps: 4 });
    await frames(page, 3);
    expect(await target(page)).toBe(`building:${found.house}`);
    await attach(page, testInfo, "a house in front of the street on screen is picked over it");
  });

  await test.step("a drag that starts on the street passes over the houses, and removes them with the street", async () => {
    await look(page, 4296, 4570, 220);
    const left = (await live(page)).length;
    expect(left).toBeGreaterThan(0);
    const log = (await logTypes(page)).length;
    const a = await screenAt(page, 4210, 4600);
    const b = await screenAt(page, 4385, 4600);
    await page.mouse.move(a.x, a.y, { steps: 4 });
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 30 });
    await frames(page, 3);
    await expect(tag).toHaveAttribute("data-kind", "road");
    // The grower keeps filling the lots cleared above, so the count is checked against none left after.
    expect(Number(await tag.getAttribute("data-buildings"))).toBeGreaterThanOrEqual(left);
    await attach(page, testInfo, "a drag along the street takes the street and the houses on it");
    await page.mouse.up();
    await expect.poll(async () => (await live(page)).length, { timeout: 30_000 }).toBe(0);
    expect((await logTypes(page)).slice(log)).toEqual(["BulldozeRoad"]);
    expect(await roadsOn(page, 4600)).toEqual([]);
    expect(await roadsOn(page, 4480)).toHaveLength(1);
    await away(page);
    await attach(page, testInfo, "the street and its houses gone, one log entry");
  });

  await test.step("an outside connection reads as one that cannot be removed, and a click sends nothing", async () => {
    const stub = await page.evaluate((fixed) => {
      const r = window.cityCouncil.mirror.state?.roads;
      if (!r) return null;
      for (let s = 0; s < r.segFlags.length; s++) {
        if (((r.segFlags[s] ?? 0) & 1) === 0 || ((r.segFlags[s] ?? 0) & fixed) === 0) continue;
        const a = r.segA[s] ?? 0;
        const b = r.segB[s] ?? 0;
        return { seg: s, x: ((r.nodeX[a] ?? 0) + (r.nodeX[b] ?? 0)) / 2, z: ((r.nodeZ[a] ?? 0) + (r.nodeZ[b] ?? 0)) / 2 };
      }
      return null;
    }, SEG_FIXED);
    if (!stub) throw new Error("no outside connection");
    await look(page, stub.x, stub.z, 150);
    await moveTo(page, stub.x, stub.z);
    expect(await target(page)).toBe(`road:${stub.seg}`);
    await expect(tag).toHaveAttribute("data-ok", "false");
    await expect(tag).toHaveAttribute("data-fixed", "true");
    await expect(page.locator("#bulldoze-reason")).toHaveText("This road is fixed and cannot be removed");
    await attach(page, testInfo, "an outside connection cannot be removed");
    const log = (await logTypes(page)).length;
    await page.mouse.down();
    await page.mouse.up();
    await frames(page, 6);
    expect((await logTypes(page)).length).toBe(log);
  });

  await test.step("R is the road tool, and the shortcuts panel lists R, B and Page Up and Page Down", async () => {
    // Shift is still held from the whole-road hover, and Shift R opens the road builder (#818).
    await page.keyboard.up("Shift");
    await page.keyboard.press("KeyR");
    await expect(page.locator("#road-tool")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#bulldoze-tool")).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Backquote");
    const panel = page.locator("#debug-panel");
    await expect(panel).toContainText("road tool on or off");
    await expect(panel).toContainText("bulldozer on or off");
    await expect(panel).toContainText("Page Up, Page Down");
    await panel.getByText("Page Up, Page Down").scrollIntoViewIfNeeded();
    await attach(page, testInfo, "the shortcuts panel with the new keys");
  });
});

// Issue M6-05 (#1059): bus stops are a kind of the bulldozer's. The clock is
// held from here on, so nothing grows, moves or is charged between steps.

/** The street of houses with a stop at each end of it, ids 0 and 1, and two on a longer empty street south of it, ids 2 and 3. */
function stopCity(): SimState {
  const { state } = houseCity();
  fundCity(state, 1_000_000_000);
  buildRoads(state, [[[4180, 4700], [4420, 4700], "avenue"]]);
  let seq = 1000;
  for (const [x, z] of [[4230, 4600], [4350, 4600], [4230, 4700], [4360, 4700]] as const) {
    const result = submit(state, { seq: ++seq, playerId: "fixture", type: "PlaceStop", payload: { x, z } });
    if (!result.ok) throw new Error(`fixture stop at ${x}, ${z} refused: ${result.reason}`);
    step(state);
  }
  syncCells(state);
  return state;
}

const openStops = (page: Page) => openCity(page, stopCity(), { name: "Stops", query: "webgl&heldclock&preset=low", presetSettled: true });

/** The ids of the stops the page's copy holds. */
const liveStops = (page: Page) => page.evaluate(() => Array.from(window.cityCouncil.mirror.state?.stops.flags ?? []).flatMap((f, id) => (f ? [id] : [])));

/** Moves the pointer to stop `id`'s sign: Low draws no shelter. */
async function moveToStop(page: Page, id: number): Promise<void> {
  const piece = await page.evaluate(async (id) => (await window.cityCouncil.view).stopPlace(id)?.pieces.find((p) => p.kind === "sign") ?? null, id);
  if (!piece) throw new Error(`stop ${id} is not drawn`);
  const p = await screenAt(page, piece.x, piece.z, piece.y + 2.8);
  await page.mouse.move(p.x, p.y, { steps: 12 });
  await frames(page, 3);
}

const advance = (page: Page) => page.evaluate(() => window.cityCouncil.advance(1));

test("the bulldozer removes a bus stop by click and three by drag, for nothing and with no undo", async ({ page }, testInfo) => {
  await openStops(page);
  await look(page, 4295, 4650, 170);
  const tag = page.locator("#bulldoze-tag");
  await page.keyboard.press("KeyB");
  await moveToStop(page, 1);
  expect(await target(page)).toBe("stop:1");
  await expect(tag).toHaveAttribute("data-kind", "stop");
  await expect(tag.locator(".what")).toHaveText("Bulldoze this bus stop");
  await expect(page.locator("#bulldoze-stop-lines")).toHaveText("No bus line stops here yet");
  await expect(page.locator("#bulldoze-no-undo")).toHaveText("Can't be undone");
  await expect(tag).toHaveAttribute("data-cost", "0");
  await attach(page, testInfo, "a bus stop's tag");
  const log = (await logTypes(page)).length;
  await page.mouse.down();
  await page.mouse.up();
  await advance(page);
  await expect.poll(() => liveStops(page)).toEqual([0, 2, 3]);
  expect((await logTypes(page)).slice(log)).toEqual(["RemoveStop"]);
  expect(await page.evaluate((at) => window.cityCouncil.mirror.state?.logSpent[at], log)).toBe(0);

  // A drag that starts on a stop takes the stops it passes over, and none of the houses or roads between them.
  const houses = (await live(page)).length;
  await moveToStop(page, 0);
  await page.mouse.down();
  await moveToStop(page, 2);
  await moveToStop(page, 3);
  await expect(tag).toHaveAttribute("data-ids", "0,2,3");
  await expect(tag.locator(".what")).toHaveText("Bulldoze 3 bus stops");
  await attach(page, testInfo, "a drag over three bus stops");
  await page.mouse.up();
  await frames(page, 2);
  await advance(page);
  await expect.poll(() => liveStops(page)).toEqual([]);
  expect((await logTypes(page)).slice(log)).toEqual(Array.from({ length: 4 }, () => "RemoveStop"));
  expect(await live(page)).toHaveLength(houses);
  expect(await roadsOn(page, 4600)).toHaveLength(1);
});

test("a bus stop in front of a house is picked before the house and the road", async ({ page }, testInfo) => {
  await openStops(page);
  // Low over the street from the south, the sign across it stands before the houses on its north side.
  const g = groundAt(4230, 4600);
  await look(page, 4230, 4600, 60);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[4230, g + 24, 4660], [4230, g, 4600]] as const);
  await frames(page, 4);
  await page.keyboard.press("KeyB");
  const over = await page.evaluate(async () => {
    const cam = await window.cityCouncil.camera;
    const out = { house: null as { x: number; y: number; stop: number } | null, road: null as { x: number; y: number; stop: number } | null };
    // Round the sign across the road, whose box is a few dozen pixels tall here.
    const sign = (await window.cityCouncil.view).stopPlace(0)?.pieces.filter((p) => p.kind === "sign")[1];
    if (!sign) return out;
    const c = cam.project(sign.x, sign.y + 1.7, sign.z);
    for (let y = Math.round(c.y) - 50; y < c.y + 50 && !(out.house && out.road); y++) {
      for (let x = Math.round(c.x) - 24; x < c.x + 24; x++) {
        const stop = cam.pickStopAt(x, y);
        if (stop < 0) continue;
        if (!out.house && cam.pickBuildingAt(x, y) >= 0) out.house = { x, y, stop };
        if (!out.road && cam.pickBuildingAt(x, y) < 0 && cam.pickSegmentAt(x, y) >= 0) out.road = { x, y, stop };
      }
    }
    return out;
  });
  for (const [what, at] of Object.entries(over)) {
    if (!at) throw new Error(`no point over a stop and a ${what}`);
    await page.mouse.move(at.x, at.y, { steps: 4 });
    await frames(page, 3);
    expect(await target(page), `over a ${what}`).toBe(`stop:${at.stop}`);
  }
  await attach(page, testInfo, "a bus stop in front of a house");

  // From the north the house hides the sign, and the pointer there is on the house.
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[4230, g + 24, 4540], [4230, g, 4600]] as const);
  await frames(page, 4);
  const hidden = await page.evaluate(async () => {
    const cam = await window.cityCouncil.camera;
    const sign = (await window.cityCouncil.view).stopPlace(0)?.pieces.filter((p) => p.kind === "sign")[1];
    if (!sign) return null;
    const p = cam.project(sign.x, sign.y + 1.7, sign.z);
    return { ...p, house: cam.pickBuildingAt(p.x, p.y), stop: cam.pickStopAt(p.x, p.y) };
  });
  if (!hidden) throw new Error("the sign is not drawn");
  expect(hidden.house).toBeGreaterThanOrEqual(0);
  expect(hidden.stop).toBe(-1);
  await page.mouse.move(hidden.x, hidden.y, { steps: 4 });
  await frames(page, 3);
  expect(await target(page)).toBe(`building:${hidden.house}`);
});

test("bulldozing a road takes its bus stop, and undoing it brings the stop back", async ({ page }, testInfo) => {
  await openStops(page);
  await look(page, 4295, 4680, 150);
  const tag = page.locator("#bulldoze-tag");
  await page.keyboard.press("KeyB");
  await page.keyboard.down("Shift");
  await moveTo(page, 4295, 4700);
  await expect(tag).toHaveAttribute("data-kind", "road");
  await expect(tag).toHaveAttribute("data-stops", "2");
  await expect(page.locator("#bulldoze-stops")).toHaveText("Takes 2 bus stops");
  await attach(page, testInfo, "a road's tag counts its bus stops, marked with it");
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await frames(page, 2);
  await advance(page);
  await expect.poll(() => liveStops(page)).toEqual([0, 1]);
  expect(await roadsOn(page, 4700)).toEqual([]);
  await page.keyboard.press("Control+KeyZ");
  await frames(page, 2);
  await advance(page);
  await expect.poll(() => liveStops(page)).toEqual([0, 1, 2, 3]);
  expect(await roadsOn(page, 4700)).toHaveLength(1);
  expect(await page.evaluate(async () => (await window.cityCouncil.view).stopPlace(3)?.pieces.length)).toBe(3);
});

// Issue M6-24 (#1080): bus stations are a kind of the bulldozer's.

/** A street with the small station south of it and the large one north, a kerb stop, id 0, and a line from it to each station. */
function stationCity(): { state: SimState; buildings: number[]; stops: number[] } {
  const state = createState(SEED);
  creditMilestones(state);
  fundCity(state, 1_000_000_000);
  buildRoads(state, [[[4180, 4600], [4500, 4600], "street"]]);
  let seq = 2000;
  const send = (type: string, payload: unknown): void => {
    const result = submit(state, { seq: ++seq, playerId: "fixture", type, payload });
    if (!result.ok) throw new Error(`fixture ${type} refused: ${result.reason}`);
    step(state);
  };
  const stops = [placeStation(state, send, "busStation6", 4250, 4620), placeStation(state, send, "busStation12", 4320, 4580)];
  send("PlaceStop", { x: 4450, z: 4600 });
  const kerb = state.stops.flags.length - 1;
  send("CreateLine", { stops: [kerb, stops[0]], name: "Mill Road" });
  send("CreateLine", { stops: [kerb, stops[1]], name: "Harbour" });
  // Long enough that the stations stand, and then paused.
  for (let t = 0; t < 150; t++) step(state);
  send("SetSpeed", { speed: 0 });
  syncCells(state);
  const buildings = stops.map((stop) => state.stops.building[stop] ?? -1);
  return { state, buildings, stops };
}

test("the bulldozer removes a bus station by click, and one with its road, which then cannot be undone", async ({ page }, testInfo) => {
  const { state, buildings, stops } = stationCity();
  const [small, large] = buildings as [number, number];
  await openCity(page, state, { name: "Stations", query: "webgl&heldclock&preset=low", presetSettled: true });
  await look(page, 4290, 4600, 150);
  const tag = page.locator("#bulldoze-tag");
  const spent = (at: number) => page.evaluate((at) => window.cityCouncil.mirror.state?.logSpent[at], at);
  await page.keyboard.press("KeyB");

  await test.step("by click, at the price on its tag, which names its lines", async () => {
    await moveTo(page, 4250, 4625);
    await expect.poll(() => target(page)).toBe(`station:${small}`);
    await expect(tag).toHaveAttribute("data-kind", "station");
    await expect(tag.locator(".what")).toContainText("Bus station");
    await expect(page.locator("#bulldoze-stop-lines")).toHaveText("Lines: Mill Road");
    await expect(page.locator("#bulldoze-no-undo")).toHaveText("Can't be undone");
    const cost = Number(await tag.getAttribute("data-cost"));
    await attach(page, testInfo, "a bus station's tag");
    const log = (await logTypes(page)).length;
    await page.mouse.down();
    await page.mouse.up();
    await advance(page);
    await expect.poll(() => live(page)).toEqual([large]);
    expect((await logTypes(page)).slice(log)).toEqual(["BulldozeBusStation"]);
    expect(await spent(log)).toBe(cost);
    expect(await liveStops(page)).not.toContain(stops[0]);
  });

  await test.step("with its road, whose tag counts it, and Undo is refused", async () => {
    await moveTo(page, 4200, 4600);
    await page.keyboard.down("Shift");
    await moveTo(page, 4215, 4600);
    await expect(tag).toHaveAttribute("data-kind", "road");
    await expect(tag).toHaveAttribute("data-stations", "1");
    await expect(page.locator("#bulldoze-stations")).toHaveText("Takes 1 bus station");
    await expect(page.locator("#bulldoze-stops")).toHaveText("Takes 1 bus stop");
    await expect(page.locator("#bulldoze-no-undo")).toHaveText("Can't be undone");
    await attach(page, testInfo, "a road's tag with a bus station on it");
    const log = (await logTypes(page)).length;
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await advance(page);
    await expect.poll(() => live(page)).toEqual([]);
    expect(await liveStops(page)).toEqual([]);
    expect(await roadsOn(page, 4600)).toHaveLength(0);
    expect((await logTypes(page)).slice(log)).toEqual(["BulldozeRoad"]);
    // The Undo button and its key have nothing to bring back.
    await page.keyboard.press("Control+KeyZ");
    await advance(page);
    expect(await live(page)).toEqual([]);
    expect(await roadsOn(page, 4600)).toHaveLength(0);
  });
});
