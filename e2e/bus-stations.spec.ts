import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { buildingInfo, serialize, type SimState } from "../packages/sim/src/index";
import { BUS_TOWN, busTown, placeStation } from "../packages/client/test/bus-town";
import { setSpeed } from "./cars-steps";
import { groundAt } from "./road-fixtures";
import { frames, holdDrawing, openCity, settle } from "./helpers";

// Issue M6-24 (#1080): bus stations placed and drawn. In the bus town
// (packages/client/test/bus-town.ts) the player places a station of each
// size, ends two lines at the small one with the line tool, and is refused
// a seventh line there. Then, in a town saved with both and lines calling at
// them, buses stand in the bays, a station says its size, its lines and its
// room, and at Balanced people walk in and out where at Low there are none.
// The bulldozer's side is in bulldozer.spec.ts.
//
// The page holds the worker's clock (`?heldclock`) and the spec drives the
// motion clock by hand, so nothing depends on the runner.

type Vec3 = readonly [number, number, number];
interface BusRow {
  id: number;
  line: number;
  x: number;
  y: number;
  z: number;
  to: number;
  standing: boolean;
}
interface Walks {
  pop: Int32Array;
  trip: Int32Array;
  size: Int32Array;
  home: Int32Array;
  place: Int32Array;
  board: Int32Array;
  leave: Int32Array;
}
interface City {
  stops: { flags: ArrayLike<number>; x: ArrayLike<number>; z: ArrayLike<number>; building: ArrayLike<number> };
  lines: { flags: ArrayLike<number>; first: ArrayLike<number>; count: ArrayLike<number>; stops: ArrayLike<number> };
  log: { type: string }[];
  logSpent: number[];
}
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    sendCommand(type: string, payload: unknown): Promise<{ ok: boolean; reason?: string }>;
    buses(): { waiting: number; drawn: { buses: number; bars: number }; buses: BusRow[] };
    walkers(): { filled: boolean; drawn: number; walkers: { x: number; z: number }[] };
    freezeClock(at?: number): void;
    driveCars(seconds: number): void;
    mirror: { state: City | null; zoneWalks(zones: unknown, period: unknown, count: number): Promise<{ tick: number; result: { ok: boolean; people: number; each: number } & Walks }> };
    view: Promise<{ setPreset(preset: string): Promise<void> }>;
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 720 } });
// Stops a hang: a page load with the whole map, on a machine that may have no GPU.
test.setTimeout(240_000);

const [X0, X1] = BUS_TOWN.x;
const [Z0, , Z2] = BUS_TOWN.z;
/** Points on the lots: the small station south of the north street, and the large one north of the south street, both on open ground. */
const SMALL = { x: X1 + 120, z: Z0 + 20 };
const LARGE = { x: X0 + 120, z: Z2 - 20 };
/** The town's kerb stops, by id (busTown). */
const KERB = 6;

/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["STATION_EVIDENCE_DIR"];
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

/** Looks at (x, z) from `height` above it and `south` metres south. */
async function look(page: Page, x: number, z: number, height: number, south: number, east = 0): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x + east, g + height, z + south], [x, g, z]] as const);
  await settle(page);
}

async function moveTo(page: Page, x: number, z: number, up = 0): Promise<void> {
  const p = await page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, groundAt(x, z) + up, z] as const);
  await page.mouse.move(p.x, p.y, { steps: 3 });
  await frames(page, 3);
}
async function click(page: Page, x: number, z: number, up = 0): Promise<void> {
  await moveTo(page, x, z, up);
  await page.mouse.down();
  await page.mouse.up();
  await frames(page, 2);
}
const advance = (page: Page) => page.evaluate(() => window.cityCouncil.advance(1));

/** Each line's stops, by id. */
const lines = (page: Page) =>
  page.evaluate(() => {
    const l = window.cityCouncil.mirror.state?.lines;
    if (!l) return [];
    return Array.from(l.flags).flatMap((f, id) => (f ? [Array.from(l.stops).slice(l.first[id], (l.first[id] ?? 0) + (l.count[id] ?? 0))] : []));
  });
/** The ids of the stops that are a bus station's. */
const stations = (page: Page) =>
  page.evaluate(() => {
    const s = window.cityCouncil.mirror.state?.stops;
    return s ? Array.from(s.flags).flatMap((f, id) => (f && (s.building[id] ?? -1) >= 0 ? [id] : [])) : [];
  });

test("places a bus station of each size, ends two lines at the small one and is refused a seventh there", async ({ page }, testInfo) => {
  const town = busTown();
  await openCity(page, serialize(town), { query: "webgl&heldclock&preset=low", name: "Stations" });
  await page.evaluate(() => window.cityCouncil.freezeClock());
  const readout = page.locator("#station-tool-readout");
  const preview = () => page.evaluate(() => document.body.dataset["stationPreview"]);

  for (const { size, name, lot, at, south } of [
    { size: 6, name: "bus station", lot: "4 × 4", at: SMALL, south: -70 },
    { size: 12, name: "large bus station", lot: "7 × 5", at: LARGE, south: 80 },
  ]) {
    await test.step(`the ${name}: a ghost on the road's frontage with the price, then a click`, async () => {
      await look(page, at.x, at.z, 80, south);
      const tile = page.locator(`#station-tool-${size}`);
      await tile.click();
      await expect(tile).toHaveAttribute("aria-pressed", "true");
      await moveTo(page, at.x, at.z);
      await expect(readout).toHaveAttribute("data-ok", "true");
      await expect(readout.locator(".what")).toHaveText(new RegExp(`^Place a ${name} · \\$`));
      await expect(readout.locator(".detail")).toContainText(`${lot} lot · room for ${size} lines`);
      expect(await preview()).toBe("ok");
      await attach(page, testInfo, `the ghost of the ${name}`);
      const price = Number(await readout.getAttribute("data-price"));
      expect(price).toBeGreaterThan(0);
      const log = await page.evaluate(() => window.cityCouncil.mirror.state?.log.length ?? 0);
      await click(page, at.x, at.z);
      await advance(page);
      await expect.poll(() => page.evaluate((log) => window.cityCouncil.mirror.state?.log.slice(log).map((c) => c.type), log)).toEqual(["PlaceBusStation"]);
      expect(await page.evaluate((log) => window.cityCouncil.mirror.state?.logSpent[log], log)).toBe(price);
      // Where it stands now the lot is taken, and the readout gives the sim's reason.
      await frames(page, 3);
      await expect(readout).toHaveAttribute("data-ok", "false");
      await expect(page.locator("#station-reason")).toContainText("needs a free lot");
      expect(await preview()).toBe("refused");
      if (size === 12) await attach(page, testInfo, "a lot that is taken");
      await page.keyboard.press("Escape");
      await expect(tile).toHaveAttribute("aria-pressed", "false");
      await settle(page);
      await page.mouse.move(640, 90);
      await attach(page, testInfo, `the ${name} placed`);
    });
  }
  const [small, large] = await stations(page);
  expect([small, large]).toEqual([KERB, KERB + 1]);

  const tool = page.locator("#line-tool-readout");
  /** Draws a line from the kerb stop at (x, z) to the small station, by a click on its yard. */
  const drawTo = async (x: number, z: number) => {
    await click(page, x, z);
    await click(page, SMALL.x, SMALL.z);
    await page.keyboard.press("Enter");
    await advance(page);
  };
  await test.step("two lines drawn from kerb stops end at the small one", async () => {
    await look(page, X1, Z0 + 60, 420, 120);
    await page.keyboard.press("Comma");
    await drawTo(X1, Z0 + 120);
    await expect.poll(async () => (await lines(page)).at(-1)).toEqual([5, KERB]);
    await drawTo(X0 + 120, Z0);
    await expect.poll(async () => (await lines(page)).at(-1)).toEqual([4, KERB]);
    await attach(page, testInfo, "two lines that end at the small station");
  });

  await test.step("with six lines the small one is full, and says so", async () => {
    for (const stop of [0, 1, 2, 3]) {
      const sent = page.evaluate((stops) => window.cityCouncil.sendCommand("CreateLine", { stops }), [KERB + 1, KERB].map((s, i) => (i === 0 && stop < 2 ? stop : s)));
      await advance(page);
      expect(await sent).toMatchObject({ ok: true });
    }
    const before = await lines(page);
    await click(page, X0 + 120, Z0);
    await moveTo(page, SMALL.x, SMALL.z);
    await expect(tool).toHaveAttribute("data-does", "refused");
    await expect(tool).toContainText("This bus station is full: it takes 6 lines");
    await attach(page, testInfo, "a seventh line is refused");
    await click(page, SMALL.x, SMALL.z);
    await page.keyboard.press("Enter");
    await advance(page);
    expect(await lines(page)).toEqual(before);
    // The sim would not take it either.
    const sent = page.evaluate(() => window.cityCouncil.sendCommand("CreateLine", { stops: [0, 6] }));
    await advance(page);
    const answer = await sent;
    expect([answer.ok, answer.reason]).toEqual([false, "A bus station of this size takes at most 6 lines, and one of these has them all"]);
  });
});

/** The bus town with both stations, five lines at the small one and two at the large one. */
function stationTown(): { town: SimState; small: number; large: number } {
  const at: number[] = [];
  const town = busTown({
    before(state, send) {
      at.push(placeStation(state, send, "busStation6", SMALL.x, SMALL.z), placeStation(state, send, "busStation12", LARGE.x, LARGE.z));
      const [small, large] = at as [number, number];
      for (const from of [0, 1, 2, 3, large]) send("CreateLine", { stops: [from, small] });
      send("CreateLine", { stops: [5, large] });
      for (let line = 2; line < 8; line++) send("SetLineBuses", { line, buses: 3 });
    },
  });
  const [small, large] = at as [number, number];
  return { town, small, large };
}

test("draws buses standing in a station's bays, and says what the station takes", async ({ page }, testInfo) => {
  const { town, small, large } = stationTown();
  await openCity(page, serialize(town), { query: "webgl&heldclock&preset=low", name: "Bays" });
  await page.evaluate(() => window.cityCouncil.freezeClock());
  const buses = () => page.evaluate(() => window.cityCouncil.buses());
  const lot = (stop: number) => {
    const c = buildingInfo(town, town.stops.building[stop] ?? -1)?.corners ?? [];
    const [xs, zs] = [c.filter((_, k) => k % 2 === 0), c.filter((_, k) => k % 2 === 1)];
    return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
  };
  const within = (stop: number, rows: readonly BusRow[]) => {
    const { x0, x1, z0, z1 } = lot(stop);
    return rows.filter((b) => b.standing && b.x > x0 && b.x < x1 && b.z > z0 && b.z < z1);
  };

  await test.step("buses of more than one line stand in the small station at once, each in its own bay", async () => {
    await look(page, SMALL.x, SMALL.z, 60, -62, 24);
    await expect.poll(async () => (await buses()).waiting).toBe(0);
    await setSpeed(page, 1);
    // Driven on by hand until two lines' buses are in: their rounds differ, so it comes, and always after the same seconds.
    let inside: BusRow[] = [];
    for (let k = 0; k < 120 && new Set(inside.map((b) => b.line)).size < 2; k++) {
      await page.evaluate(() => window.cityCouncil.driveCars(4));
      inside = within(small, (await buses()).buses);
    }
    await setSpeed(page, 0);
    expect(new Set(inside.map((b) => b.line)).size).toBeGreaterThanOrEqual(2);
    for (const [i, a] of inside.entries()) for (const b of inside.slice(i + 1)) expect(Math.abs(a.z - b.z)).toBeGreaterThan(3);
    await frames(page, 2);
    await attach(page, testInfo, "buses in the bays of the small station");
  });

  await test.step("a station under the pointer says its size, its lines and its room", async () => {
    const readout = page.locator("#stop-readout");
    await moveTo(page, SMALL.x, SMALL.z + 12, 3);
    await expect(readout).toHaveAttribute("data-station", "busStation6");
    await expect(readout.locator(".what")).toHaveText("Bus station");
    await expect(readout.locator(".detail")).toHaveText("4 × 4 lot · room for 6 lines");
    await expect(page.locator("#stop-lines")).toHaveText("Lines: Line 3, Line 4, Line 5, Line 6, Line 7");
    await expect(page.locator("#station-room")).toHaveText("Takes 1 more line");
    await attach(page, testInfo, "what the small station says");
    await look(page, LARGE.x, LARGE.z, 80, 80);
    await moveTo(page, LARGE.x, LARGE.z);
    await expect(readout.locator(".detail")).toHaveText("7 × 5 lot · room for 12 lines");
    await expect(page.locator("#station-room")).toHaveText("Takes 10 more lines");
    await expect(readout).toHaveAttribute("data-stop", String(large));
    await page.keyboard.press("Slash");
    await expect(page.locator("#stop-riders")).toBeVisible();
    await attach(page, testInfo, "the large station with the transit overlay on");
    await page.keyboard.press("Slash");
  });
});

test("draws people walking in and out of a station at Balanced, and none at Low", async ({ page }, testInfo) => {
  const { town, small, large } = stationTown();
  // Small until there is something to look at: who walks where does not depend on it.
  await page.setViewportSize({ width: 320, height: 180 });
  await openCity(page, serialize(town), { query: "webgl&heldclock&preset=balanced", name: "People" });
  await page.evaluate(() => window.cityCouncil.freezeClock());
  await holdDrawing(page, true);
  // Nobody lives here, so the sim's answer is stood in for: riders who walk from the large station's lot to a bus at the small one, and back.
  await page.evaluate(
    ({ from, board }) => {
      window.cityCouncil.mirror.zoneWalks = (_zones, _period, count) => {
        const all = (of: (k: number) => number) => Int32Array.from({ length: count }, (_, k) => of(k));
        return Promise.resolve({
          tick: 0,
          result: { ok: true, people: 1e5, each: 1e5 / count, pop: all((k) => k), trip: all((k) => k % 2), size: all(() => 1), home: all(() => from), place: all(() => from), board: all(() => board), leave: all(() => board) },
        });
      };
    },
    { from: town.stops.building[large] ?? -1, board: small },
  );
  await look(page, SMALL.x, SMALL.z, 40, -48, 20);
  const walkers = () => page.evaluate(() => window.cityCouncil.walkers());
  await expect.poll(async () => (await walkers()).filled, { timeout: 60_000 }).toBe(true);
  const c = buildingInfo(town, town.stops.building[small] ?? -1)?.corners ?? [];
  const [xs, zs] = [c.filter((_, k) => k % 2 === 0), c.filter((_, k) => k % 2 === 1)];
  const inYard = (rows: readonly { x: number; z: number }[]) => rows.filter((w) => w.x > Math.min(...xs) && w.x < Math.max(...xs) && w.z > Math.min(...zs) + 1 && w.z < Math.max(...zs));
  const people = inYard((await walkers()).walkers);
  expect(people.length).toBeGreaterThan(0);
  // On the marked way from the sidewalk to the hall, clear of the bays.
  expect(Math.max(...people.map((p) => p.x)) - Math.min(...people.map((p) => p.x))).toBeLessThan(6);
  await page.setViewportSize({ width: 1280, height: 720 });
  await holdDrawing(page, false);
  await frames(page, 2);
  await attach(page, testInfo, "people walking in and out of the small station");
  await page.setViewportSize({ width: 320, height: 180 });
  await page.evaluate(async () => (await window.cityCouncil.view).setPreset("low"));
  await expect.poll(async () => (await walkers()).drawn).toBe(0);
});
