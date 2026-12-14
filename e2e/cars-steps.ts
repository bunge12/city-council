import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CARS } from "../packages/client/src/render/config";
import { generateTerrain, heightAt, serialize, type SimState } from "../packages/sim/src/index";
import { GATE, QUIET, segmentNear, volumes } from "./cars-town";
import { loadReport, openCity } from "./helpers";

// Issue M5-19 (#483): cars on screen, as steps for cars.spec.ts and the M5
// walkthrough (#487). The cars town is grown in Node until
// a morning peak's assignment has landed: an avenue that carries every
// morning commute and a quiet street with a few houses on it. The page
// holds the worker's clock (`?heldclock`), so the sim moves only a tick at
// a time when the spec unpauses, and `tripPops` gives the same pops to the
// spec as it gave the page; the cars run on the motion clock (M5.5-01),
// which stands still under the chromium project's cheap frames, so the spec
// drives it wherever it waits for the cars to move. At street
// level over the avenue the spec finds more cars on it than on the quiet
// street, clicks a car and finds the home and workplace `tripPops` gave in
// its panel with who is in it (M5-28), and follows a car on a short trip to
// its workplace. It clicks cars with the game paused, so they stand still
// however slow the runner is (#551), and checks that paused, they stay still.

type Vec3 = readonly [number, number, number];
interface CarRow {
  id: number;
  pop: number;
  trip: number;
  home: number;
  place: number;
  origin: number;
  destination: number;
  period: number;
  x: number;
  y: number;
  z: number;
  seg: number;
  seconds: number;
  duration: number;
  endX: number;
  endZ: number;
  leader: number;
  rate: number;
  stoppedAt: number;
}
declare const document: { querySelector(selector: string): { getAttribute(name: string): string | null } | null };
declare function requestAnimationFrame(callback: () => void): number;
declare const window: {
  cityCouncil: {
    sendCommand(type: string, payload: unknown): Promise<{ ok: boolean }>;
    advance(steps: number): Promise<void>;
    cars(): { asks: number; asking: boolean; target: number; sources: { seg: number }[]; followed: number | null; cars: CarRow[] };
    freezeClock(at?: number): void;
    freeClock(): void;
    resetCars(): void;
    driveCars(seconds: number): void;
    mirror: {
      building(id: number): { corners: number[] | null; density: number } | null;
      tripPops(origin: number, destination: number, period: number, count: number): Promise<{ tick: number; result: { ok: boolean; pop: ArrayLike<number>; home: ArrayLike<number>; place: ArrayLike<number> } }>;
    };
    camera: Promise<{
      lastPick: unknown;
      rig: { setPose(position: Vec3, target: Vec3): void; pose: { target: { x: number; z: number } } };
      project(x: number, y: number, z: number): { x: number; y: number };
    }>;
  };
};

const TERRAIN = generateTerrain(2026);
/** One cycle of the lights where the street meets the avenue, in car seconds: the street's phase and the avenue's, each green, amber and all-red. */
const LIGHTS_CYCLE = 2 * (CARS.signalGreen + CARS.signalAmber + CARS.signalAllRed);
/** The step the spec drives the cars' clock in, seconds: a frame at 30 frames a second, as the unit tests drive them. */
const DRIVE_STEP = 1 / 30;
/** Car seconds a try of `clickStillCar` that finds no car to click drives before the next: enough for the cars in view to change. */
const EMPTY_DRIVE = 3;
const SHOTS = "test-results/cars";

/** Puts the camera `height` metres over the ground at (x, z), looking at it from the south, `back` metres south for each metre up. */
async function lookAt(page: Page, x: number, z: number, height: number, back = 0.9): Promise<void> {
  const y = heightAt(TERRAIN, x, z);
  await page.evaluate(
    async ({ x, y, z, height, back }) => {
      const camera = await window.cityCouncil.camera;
      camera.rig.setPose([x, y + height, z + height * back], [x, y, z]);
    },
    { x, y, z, height, back },
  );
}

/**
 * Clicks the car `id` where it is drawn now, and returns the car whose panel
 * opened, as it is now, or null. On a slow runner the car can move on
 * between being found and the click, and since cars queue (#547) the panel
 * may open for the car behind it, so the caller checks the car it gets.
 * Whether the click opened a panel is read once the page has handled it,
 * counted in frames, not waited for in wall time: a frame takes most of a
 * second on a slow runner, and a wait of a second there counted clicks that
 * opened the panel as misses until every try was spent.
 */
async function clickCar(page: Page, id: number): Promise<CarRow | null> {
  // A panel still open from an earlier click names its car until the new one opens. Read first: the
  // click must follow finding where the car is drawn at once, before it drives on.
  const before = await page.evaluate(() => document.querySelector("#car-panel")?.getAttribute("data-car") ?? null);
  // Straight over the car, a little ahead of it, as a player would look: since cars keep to every lane (#547),
  // one in an avenue's outer lane is often behind a tower from any slant, and a click does not pick a car
  // behind a building. Two frames to draw the view, then where the car is drawn now.
  const at = await page.evaluate(async (id) => {
    const find = () => window.cityCouncil.cars().cars.find((c) => c.id === id);
    const car = find();
    if (!car) return null;
    const camera = await window.cityCouncil.camera;
    camera.rig.setPose([car.x, car.y + 90, car.z + 4], [car.x, car.y, car.z]);
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(null))));
    const now = find();
    // Unset, so the page says when it has handled the click.
    camera.lastPick = undefined;
    return now ? camera.project(now.x, now.y + 0.8, now.z) : null;
  }, id);
  if (!at) return null;
  await page.mouse.click(at.x, at.y);
  // The page picks the car and opens its panel in the same call that sets `lastPick`, and the panel is drawn
  // before the next frame. A click the map did not get, under a window, sets no pick: a few frames, then a miss.
  const opened = await page.evaluate(
    async ({ id, before }) => {
      const camera = await window.cityCouncil.camera;
      const frame = () => new Promise((done) => requestAnimationFrame(() => done(null)));
      for (let k = 0; k < 10 && camera.lastPick === undefined; k++) await frame();
      await frame();
      const now = document.querySelector("#car-panel")?.getAttribute("data-car") ?? null;
      return now !== null && (now !== before || now === String(id)) ? now : null;
    },
    { id, before },
  );
  if (opened === null) return null;
  return page.evaluate((id) => window.cityCouncil.cars().cars.find((c) => String(c.id) === id) ?? null, opened);
}

/** Whether `car` has at least `least` seconds left to drive and at most `most`, and is on its way to work if `toWork`. */
function fits(car: CarRow, least: number, most: number, toWork: boolean): boolean {
  const left = car.duration - car.seconds;
  return left >= least && left <= most && (!toWork || car.trip === 0);
}

/**
 * Sets the game speed by command and waits for the page to show it. The
 * page holds the clock, so the step that applies it is the spec's own: a
 * paused step moves no tick, and unpausing moves one.
 */
async function setSpeed(page: Page, speed: number): Promise<void> {
  expect(await page.evaluate(async (speed) => {
    const settled = window.cityCouncil.sendCommand("SetSpeed", { speed });
    await window.cityCouncil.advance(1);
    return settled;
  }, speed)).toMatchObject({ ok: true });
  await expect(page.locator("#sim-speed")).toHaveText(speed === 0 ? "paused" : `${speed}x`);
}

/**
 * Clicks a car with between `least` and `most` seconds left to drive, with
 * the game paused so the cars stand still: a car keeps the time it was
 * picked with however long the click takes on a slow runner, and is where
 * it was drawn when the click lands. With `drive`, the cars drive on for a
 * moment between tries; unpausing steps a tick, so without it the game
 * stays paused on one tick and each try clicks a car not tried yet. A try
 * that finds no car to click drives `EMPTY_DRIVE` car seconds, not half of
 * one: a try costs seconds of wall time on a slow runner, and a view whose
 * cars all have the wrong trip waits for one of them to go before another
 * comes in (#702). How many tries it took is logged, so a slow search shows
 * in the CI log.
 * Returns the car with its panel open and the game still paused, or null.
 */
async function clickStillCar(page: Page, least: number, most: number, toWork: boolean, tries: number, drive = true): Promise<CarRow | null> {
  const tried: number[] = [];
  let driven = 0;
  for (let attempt = 0; attempt < tries; attempt++) {
    await setSpeed(page, 0);
    const candidate = await carWithTime(page, least, most, toWork, drive ? [] : tried);
    if (candidate) tried.push(candidate.id);
    // Cars queue (#547), so the panel may open for one drawn over the candidate: the car it opened for has to fit too.
    const opened = candidate ? await clickCar(page, candidate.id) : null;
    if (opened && fits(opened, least, most, toWork)) {
      if (attempt > 0) console.log(`cars: a car with ${least} to ${most} s left${toWork ? " on its way to work" : ""} clicked on try ${attempt + 1}, after ${driven} car seconds`);
      return opened;
    }
    if (drive) {
      await setSpeed(page, 1);
      // Driven too: under cheap frames the clock stands, and the cars move only when the spec drives it.
      const seconds = candidate ? 0.5 : EMPTY_DRIVE;
      await page.evaluate((seconds) => window.cityCouncil.driveCars(seconds), seconds);
      driven += seconds;
      await page.waitForTimeout(500);
    }
  }
  console.log(`cars: no car with ${least} to ${most} s left${toWork ? " on its way to work" : ""} clicked in ${tries} tries, after ${driven} car seconds`);
  return null;
}

/** A car, one with the road clear ahead (#547) if there is one, that has at least `least` seconds left to drive, and at most `most`. */
async function carWithTime(page: Page, least: number, most: number, toWork: boolean, skip: readonly number[] = []): Promise<CarRow | null> {
  return page.evaluate(
    ({ least, most, toWork, skip }) => {
      const left = (c: { duration: number; seconds: number }) => c.duration - c.seconds;
      const cars = window.cityCouncil.cars().cars.filter((c) => left(c) >= least && left(c) <= most && (!toWork || c.trip === 0) && !skip.includes(c.id));
      return cars.sort((a, b) => Number(a.leader >= 0) - Number(b.leader >= 0) || left(a) - left(b))[0] ?? null;
    },
    { least, most, toWork, skip },
  );
}

/**
 * Which of the walk's steps to run: all of them, the cars on the roads and at
 * the lights, a clicked car's panel, or a clicked car's route, follow and
 * arrival with the paused cars after.
 */
export type CarsPart = "all" | "roads" | "clicks" | "follow";

/**
 * The cars walk on `town`, the cars town (cars-town.ts), opened with
 * `query` and the worker's clock held. cars.spec.ts runs it in three parts,
 * each in a test of its own with its own city and time limit, because the
 * whole walk took longer than one limit on the slowest runners (#737), and
 * so did the clicks in one part (#785). The M5 close-out's walkthrough (#487)
 * runs all of it as its step 12. Each step sets up its own view and clock,
 * so no part needs anything another part's steps left behind.
 */
export async function carsWalk(page: Page, testInfo: TestInfo, town: SimState, query = "webgl&heldclock", shots = SHOTS, part: CarsPart = "all"): Promise<void> {
  const roads = part === "all" || part === "roads";
  const clicks = part === "all" || part === "clicks";
  const follow = part === "all" || part === "follow";
  mkdirSync(shots, { recursive: true });
  const { avenue, quiet } = volumes(town);
  // The fixture's premise: the avenue carries the morning, the quiet street almost nothing.
  expect(avenue).toBeGreaterThan(20 * quiet);
  const avenueSegs = [segmentNear(town, 5400, 960), segmentNear(town, 5900, 960), segmentNear(town, 5200, 960)];
  const quietSeg = segmentNear(town, QUIET.from.x, (QUIET.from.z + QUIET.to.z) / 2);

  await openCity(page, serialize(town), { query, name: "Cars", timeout: 120_000 });

  if (roads) await test.step("at street level over the avenue there are more cars on it than on the quiet street", async () => {
    await lookAt(page, 5592, 1000, 220);
    await page.waitForFunction(() => {
      const c = window.cityCouncil.cars();
      return c.asks > 0 && !c.asking && c.cars.length >= 2;
    }, null, { timeout: 60_000 });
    const report = await page.evaluate(() => window.cityCouncil.cars());
    // The busiest segments asked about are the avenue's.
    expect(avenueSegs).toContain(report.sources[0]?.seg);
    let onAvenue = 0;
    let onQuiet = 0;
    for (let k = 0; k < 10; k++) {
      const cars = await page.evaluate(() => window.cityCouncil.cars().cars);
      onAvenue += cars.filter((c) => avenueSegs.includes(c.seg)).length;
      onQuiet += cars.filter((c) => c.seg === quietSeg).length;
      await page.waitForTimeout(200);
    }
    expect(onAvenue).toBeGreaterThan(onQuiet);
    expect(onAvenue).toBeGreaterThan(0);
    await page.screenshot({ path: `${shots}/cars-street-level.png` });
    await testInfo.attach("cars at street level", { path: `${shots}/cars-street-level.png`, contentType: "image/png" });
    // Closer in, where a car is big enough to click.
    await lookAt(page, 5700, 960, 60);
    await page.waitForFunction(() => window.cityCouncil.cars().cars.length >= 1, null, { timeout: 60_000 });
    await page.screenshot({ path: `${shots}/cars-close.png` });
    await testInfo.attach("cars on the avenue, close", { path: `${shots}/cars-close.png`, contentType: "image/png" });
  });

  if (roads) await test.step("above the height cars are drawn to they vanish (#547)", async () => {
    await lookAt(page, 5592, 1000, 1500);
    await page.waitForFunction(() => window.cityCouncil.cars().cars.length === 0, null, { timeout: 10_000 });
    await lookAt(page, 5592, 1000, 220);
    await page.waitForFunction(() => window.cityCouncil.cars().cars.length >= 1, null, { timeout: 60_000 });
  });

  if (roads) await test.step("cars wait their turn at the lights where the street meets the avenue", async () => {
    // Both ends of the avenue's busy stretch meet a street, and an avenue among the roads gives each junction signals.
    // The cars run on the motion clock, which a frame moves by its length, the cars at most `CARS.mostSecondsPerFrame`
    // of it, so a slow page drives fewer car seconds in the same wall time, in bigger steps, and different cars meet the
    // red. The spec freezes the clock and drives it itself in fixed steps until a red holds one short of the junction:
    // the same car seconds on any runner. The avenue is red half of each cycle, and cars keep coming along it.
    await lookAt(page, GATE.x, GATE.z, 220);
    // From the seed: the cars of this view are the same whatever the steps before drove.
    await page.evaluate(() => {
      window.cityCouncil.freezeClock();
      window.cityCouncil.resetCars();
    });
    try {
      let held: CarRow | null = null;
      let driven = 0;
      // Between drives the page draws, and fills the view with cars from the sim's answers.
      while (!held && driven < 8 * LIGHTS_CYCLE) {
        held = await page.evaluate(
          ({ seconds, step }) => {
            const find = () => window.cityCouncil.cars().cars.find((c) => c.stoppedAt >= 0 && c.rate < 0.05) ?? null;
            for (let t = 0; t < seconds && !find(); t += step) window.cityCouncil.driveCars(step);
            return find();
          },
          { seconds: LIGHTS_CYCLE / 4, step: DRIVE_STEP },
        );
        driven += LIGHTS_CYCLE / 4;
      }
      if (!held) throw new Error(`no car was held at the lights in ${driven} car seconds; cars: ${JSON.stringify(await page.evaluate(() => window.cityCouncil.cars()))}`);
      // Held still, the car is where the red stopped it when the camera gets there.
      await lookAt(page, held.x, held.z, 70, 0.5);
      await page.screenshot({ path: `${shots}/cars-at-lights.png` });
      await testInfo.attach("a car held at the lights", { path: `${shots}/cars-at-lights.png`, contentType: "image/png" });
    } finally {
      await page.evaluate(() => window.cityCouncil.freeClock());
    }
  });

  if (clicks) await test.step("a clicked car shows the home and workplace tripPops gave its pop", async () => {
    // Nearly straight down: the towers beside the avenue hide cars from a low angle, and a click does not pick a car behind a building.
    await lookAt(page, 5592, 960, 120, 0.15);
    await page.waitForFunction(() => window.cityCouncil.cars().cars.length >= 1, null, { timeout: 60_000 });
    // Paused on one tick throughout: `tripPops` picks by the tick, so the spec's question must come on the tick the page asked on.
    const car = await clickStillCar(page, 4, 1e9, false, 40, false);
    if (!car) throw new Error("no car could be clicked");
    const panel = page.locator("#car-panel");
    await expect(panel).toBeVisible();
    const given = await page.evaluate(async (c) => {
      const answer = await window.cityCouncil.mirror.tripPops(c.origin, c.destination, c.period, 20);
      const r = answer.result;
      const k = Array.from(r.pop).indexOf(c.pop);
      return k < 0 ? null : { home: r.home[k], place: r.place[k] };
    }, car);
    expect(given, `pop ${car.pop} is one tripPops gives on its pair`).not.toBeNull();
    await expect(page.locator("#car-pop")).toHaveAttribute("data-pop", String(car.pop));
    // Who is in it (M5-28): a house's pop is a household, a denser home's a block the car is one of. The pop's number is not shown.
    const density = await page.evaluate((home) => window.cityCouncil.mirror.building(home)?.density ?? null, car.home);
    await expect(page.locator("#car-pop")).toHaveAttribute("data-home-density", String(density));
    await expect(page.locator("#car-pop")).toHaveText(density === 1 ? /^Household of \d+$/ : /^(Commuter|Shopper), (one of [\d,]+ residents|the only resident) of this block$/);
    await expect(page.locator('#car-panel [data-role="home"]')).toHaveAttribute("data-building", String(given?.home));
    await expect(page.locator('#car-panel [data-role="place"]')).toHaveAttribute("data-building", String(given?.place));
    await expect(page.locator("#car-going")).not.toBeEmpty();
    await expect(page.locator("#car-origin")).toBeVisible();
    // How far along its route it is, as the page's own car says.
    await expect(page.locator("#car-progress")).toHaveAttribute("data-percent", /^\d+$/);
    await expect(page.locator("#car-destination")).toBeVisible();
    await panel.screenshot({ path: `${shots}/car-panel.png` });
    await page.screenshot({ path: `${shots}/car-panel-page.png` });
    await testInfo.attach("the car panel", { path: `${shots}/car-panel.png`, contentType: "image/png" });
    // The destination is a button that takes the camera to its lot.
    const destination = Number(await page.locator("#car-destination").getAttribute("data-building"));
    await page.locator("#car-destination").click();
    const off = await page.evaluate(async (id) => {
      const c = window.cityCouncil.mirror.building(id)?.corners ?? [];
      let x = 0;
      let z = 0;
      for (let i = 0; i < c.length; i += 2) {
        x += c[i] ?? 0;
        z += c[i + 1] ?? 0;
      }
      const t = (await window.cityCouncil.camera).rig.pose.target;
      return c.length ? Math.hypot(t.x - x / (c.length / 2), t.z - z / (c.length / 2)) : null;
    }, destination);
    expect(off).not.toBeNull();
    expect(off ?? Infinity).toBeLessThan(1);
    // The panel's car is kept though the camera left it, so its progress still shows and Follow can take the camera back.
    await setSpeed(page, 1);
    await page.waitForTimeout(500);
    // Unless it got there in the meantime: then the panel says it arrived.
    const kept = await page.evaluate((id) => window.cityCouncil.cars().cars.some((c) => c.id === id) || document.querySelector("#car-panel")?.getAttribute("data-arrived") === "true", car.id);
    expect(kept, "the panel's car is still driving, or arrived").toBe(true);
    await expect(page.locator("#car-progress")).toHaveAttribute("data-percent", /^\d+$/);
    await setSpeed(page, 0);
    await page.screenshot({ path: `${shots}/car-destination.png` });
    await testInfo.attach("the camera at the car's destination", { path: `${shots}/car-destination.png`, contentType: "image/png" });
    await page.locator("#car-panel .stats-close").click();
    await expect(panel).toBeHidden();
    await setSpeed(page, 1);
  });

  if (follow) await test.step("a clicked car shows its route and pins; followed, Space resumes the game and the camera turns and zooms on it (#619)", async () => {
    await lookAt(page, 5592, 960, 120, 0.15);
    await page.waitForFunction(() => window.cityCouncil.cars().cars.length >= 1, null, { timeout: 60_000 });
    // Paused, so the car stands where it was clicked however slow the runner is.
    const car = await clickStillCar(page, 8, 1e9, false, 40);
    if (!car) throw new Error("no car could be clicked");
    const panel = page.locator("#car-panel");
    // Its route still to drive, a pin over it and one over each end of its trip that has a lot on the map.
    const ends = await page.evaluate((c) => {
      const has = (id: number) => (window.cityCouncil.mirror.building(id)?.corners?.length ?? 0) >= 2;
      const [origin, destination] = c.trip === 1 ? [c.place, c.home] : [c.home, c.place];
      return [has(origin) ? "origin" : "", has(destination) ? "destination" : ""].filter((s) => s !== "");
    }, car);
    expect(ends.length, "the car's trip has a lot at one end at least").toBeGreaterThan(0);
    await expect(page.locator("body")).toHaveAttribute("data-car-pins", [...ends, "car"].join(" "));
    expect(Number(await page.locator("body").getAttribute("data-car-route"))).toBeGreaterThan(1);
    await expect(page.locator("#car-origin .car-place-dot")).toBeVisible();
    await expect(page.locator("#car-destination .car-place-dot")).toBeVisible();
    // From above the middle of what is left of the trip, high enough to take in both ends but below where cars go.
    const across = Math.hypot(car.endX - car.x, car.endZ - car.z);
    await lookAt(page, (car.x + car.endX) / 2, (car.z + car.endZ) / 2, Math.min(800, Math.max(220, 1.1 * across)), 0.35);
    // The pointer off the map, so no readout covers it.
    await page.mouse.move(640, 20);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(null)))));
    await page.screenshot({ path: `${shots}/car-route.png` });
    await testInfo.attach("a clicked car's route, with pins over it and its trip's ends", { path: `${shots}/car-route.png`, contentType: "image/png" });

    await page.locator("#car-follow").click();
    await expect(panel).toHaveAttribute("data-following", "true");
    // The click leaves no focus on Follow, so Space resumes the game rather than letting the car go.
    expect(await page.evaluate(() => (globalThis as unknown as { document: { activeElement: { id: string } | null } }).document.activeElement?.id ?? "")).not.toBe("car-follow");
    // The clock is frozen while the game runs, so the car does not drive on to its end however slow the runner is.
    await page.evaluate(() => window.cityCouncil.freezeClock());
    await page.keyboard.press("Space");
    // The page holds the worker's clock: the speed lands on the next step.
    await page.evaluate(() => window.cityCouncil.advance(1));
    await expect(page.locator("#sim-speed")).toHaveText("1x");
    await expect(panel).toHaveAttribute("data-following", "true");
    await page.screenshot({ path: `${shots}/car-follow-space.png` });
    await testInfo.attach("Space resumes the game and the car is still followed", { path: `${shots}/car-follow-space.png`, contentType: "image/png" });
    // Paused again for the camera moves, so the car stands still while they are checked.
    await setSpeed(page, 0);
    await page.evaluate(() => window.cityCouncil.freeClock());

    const twoFrames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(null)))));
    const pose = () =>
      page.evaluate(async (id) => {
        const camera = await window.cityCouncil.camera;
        const p = camera.rig.pose as unknown as { target: { x: number; z: number }; distance: number; yaw: number };
        const c = window.cityCouncil.cars().cars.find((c) => c.id === id);
        return { x: p.target.x, z: p.target.z, distance: p.distance, yaw: p.yaw, car: c ? { x: c.x, z: c.z } : null, following: document.querySelector("#car-panel")?.getAttribute("data-following") };
      }, car.id);
    const before = await pose();
    expect(before.car).not.toBeNull();
    // The wheel off to one side zooms on the car, not on the ground under the pointer.
    const box = await page.locator("#view").boundingBox();
    if (!box) throw new Error("no canvas");
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.6);
    await page.mouse.wheel(0, -400);
    await twoFrames();
    // A right drag turns the camera round the car.
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.6);
    await page.mouse.down({ button: "right" });
    await page.mouse.move(box.x + box.width * 0.5 + 160, box.y + box.height * 0.55, { steps: 8 });
    await page.mouse.up({ button: "right" });
    // Page Up tilts it, from the keyboard: held for two frames, which read the keys held.
    await page.keyboard.down("PageUp");
    await twoFrames();
    await page.keyboard.up("PageUp");
    await twoFrames();
    const after = await pose();
    expect(after.following).toBe("true");
    expect(after.distance).toBeLessThan(before.distance);
    expect(Math.abs(after.yaw - before.yaw)).toBeGreaterThan(0.05);
    expect(Math.hypot(after.x - (after.car?.x ?? Infinity), after.z - (after.car?.z ?? Infinity))).toBeLessThan(0.5);
    await page.mouse.move(640, 20);
    await twoFrames();
    await page.screenshot({ path: `${shots}/car-follow-turned.png` });
    await testInfo.attach("a followed car, the camera turned and zoomed round it", { path: `${shots}/car-follow-turned.png`, contentType: "image/png" });
    // A pan, by keys or drag, lets the car go.
    await page.keyboard.down("KeyW");
    await twoFrames();
    await page.keyboard.up("KeyW");
    await expect(panel).toHaveAttribute("data-following", "false");
    await page.locator("#car-panel .stats-close").click();
    await expect(panel).toBeHidden();
    await expect(page.locator("body")).toHaveAttribute("data-car-pins", "");
    await expect(page.locator("body")).toHaveAttribute("data-car-route", "0");
    await setSpeed(page, 1);
  });

  if (follow) await test.step("a followed car on a short trip ends at its workplace", async () => {
    await lookAt(page, 5592, 960, 120, 0.15);
    const car = await clickStillCar(page, 3, 40, true, 80);
    if (!car) {
      // What the cars were doing, so a failure on CI says why none would do: sampled twice, a second apart, the game running.
      const sample = () =>
        page.evaluate(() => {
          const c = window.cityCouncil.cars();
          return { asks: c.asks, asking: c.asking, target: c.target, cars: c.cars.map((c) => ({ id: c.id, trip: c.trip, seconds: Math.round(c.seconds * 10) / 10, left: Math.round(c.duration - c.seconds), leader: c.leader, rate: Math.round(c.rate * 100) / 100 })) };
        });
      const first = await sample();
      await page.waitForTimeout(1_000);
      const second = await sample();
      throw new Error(`no car on a short trip to work could be clicked; cars: ${JSON.stringify(first)}; a second later: ${JSON.stringify(second)}; page: ${await loadReport(page)}`);
    }
    await page.locator("#car-follow").click();
    await expect(page.locator("#car-panel")).toHaveAttribute("data-following", "true");
    // Followed while still, then on its way, driven a second of car time at a time, with a frame between for the
    // panel: under cheap frames the clock stands, and otherwise the frames drive it too. The limit is in car seconds,
    // so a slow runner drives as far as a fast one: twice its time left, since it may queue behind another car, and a
    // whole cycle of the lights.
    await setSpeed(page, 1);
    const left = car.duration - car.seconds;
    await page.evaluate(async (most) => {
      const arrived = () => document.querySelector("#car-panel")?.getAttribute("data-arrived") === "true";
      for (let driven = 0; driven < most && !arrived(); driven++) {
        window.cityCouncil.driveCars(1);
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
    }, Math.ceil(2 * left + LIGHTS_CYCLE));
    await expect(page.locator("#car-panel")).toHaveAttribute("data-arrived", "true");
    await expect(page.locator("#car-panel")).toHaveAttribute("data-following", "false");
    await expect(page.locator("#car-progress")).toHaveAttribute("data-percent", "100");
    // Its path ends at the front of its workplace's lot, and the camera followed it there.
    const end = await page.evaluate(async (place) => {
      const c = window.cityCouncil.mirror.building(place)?.corners;
      const camera = await window.cityCouncil.camera;
      const t = camera.rig.pose.target;
      return c ? { front: { x: ((c[0] ?? 0) + (c[6] ?? 0)) / 2, z: ((c[1] ?? 0) + (c[7] ?? 0)) / 2 }, camera: { x: t.x, z: t.z } } : null;
    }, car.place);
    expect(end).not.toBeNull();
    // The road's middle, give or take a lane, is within half the avenue of the lot's front.
    expect(Math.hypot(car.endX - (end?.front.x ?? 0), car.endZ - (end?.front.z ?? 0))).toBeLessThan(20);
    // The camera stopped where the car did.
    expect(Math.hypot((end?.camera.x ?? 0) - car.endX, (end?.camera.z ?? 0) - car.endZ)).toBeLessThan(1);
    await page.screenshot({ path: `${shots}/car-arrived.png` });
    await testInfo.attach("a followed car at its workplace", { path: `${shots}/car-arrived.png`, contentType: "image/png" });
    // Escape closes the car panel, as it does every other window.
    await page.keyboard.press("Escape");
    await expect(page.locator("#car-panel")).toBeHidden();
  });

  if (follow) await test.step("paused, the cars stand still", async () => {
    await setSpeed(page, 0);
    const before = await page.evaluate(() => window.cityCouncil.cars().cars);
    expect(before.length).toBeGreaterThan(0);
    await page.waitForTimeout(1_000);
    const after = await page.evaluate(() => window.cityCouncil.cars().cars);
    for (const car of before) {
      const now = after.find((c) => c.id === car.id);
      expect(now, `car ${car.id} is still there`).toBeDefined();
      expect([now?.x, now?.z, now?.seconds]).toEqual([car.x, car.z, car.seconds]);
    }
    await page.screenshot({ path: `${shots}/cars-paused.png` });
    await testInfo.attach("paused, the cars stand still", { path: `${shots}/cars-paused.png`, contentType: "image/png" });
  });
}
