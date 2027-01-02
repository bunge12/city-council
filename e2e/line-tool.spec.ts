import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { LINES_BALANCE, MORNING_PEAK, TIME_BALANCE, TRAFFIC_PERIODS, createState, creditMilestones, fundCity, serialize, step, submit, withLines, type SimState } from "../packages/sim/src/index";
import { SEED, groundAt } from "./road-fixtures";
import { frames, openCity, settle } from "./helpers";

// Issue M6-06 (#1060): the bus line tool and the bus line panel. Three lines
// are drawn on a grid of streets by clicking stops: one of four stops, a
// loop, and one through a stop placed on the way. Then the panel adds and
// removes a bus, renames, recolours, reorders, adds stops and deletes, and
// with the most lines a city may hold it scrolls inside the layout.
//
// The page holds the worker's clock (`?heldclock`), so the sim steps only
// when the spec says.

type Vec3 = readonly [number, number, number];
interface Lines {
  flags: ArrayLike<number>;
  colour: ArrayLike<number>;
  buses: ArrayLike<number>;
  first: ArrayLike<number>;
  count: ArrayLike<number>;
  stops: ArrayLike<number>;
  names: readonly string[];
}
interface LinePaths {
  from: ArrayLike<number>;
  hopFirst: ArrayLike<number>;
  hopCount: ArrayLike<number>;
  hopTime: ArrayLike<number>;
}
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    mirror: { state: { lines: Lines; linePaths: LinePaths; stops: { flags: ArrayLike<number>; x: ArrayLike<number>; z: ArrayLike<number> } } | null };
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 720 } });
// Stops a hang: a page load with the whole map, on a machine that may have no GPU.
test.setTimeout(240_000);

/** Three streets each way, 200 m apart, with a stop in the middle of each block's side along the first two rows. */
const X = [4180, 4380, 4580] as const;
const Z = [4460, 4660, 4860] as const;
const STOPS = [
  [4280, 4460],
  [4480, 4460],
  [4580, 4560],
  [4480, 4660],
  [4280, 4660],
  [4180, 4560],
] as const;
/** Where the third line's stop is placed on the way: on the south street, where none stands. */
const ON_THE_WAY = [4380, 4860] as const;

let seq = 0;
function send(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type, payload });
  if (!result.ok) throw new Error(`${type} ${JSON.stringify(payload)} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
}

function city(lines = 0): SimState {
  const state = createState(SEED);
  creditMilestones(state);
  fundCity(state, 1_000_000_000);
  const road = (x0: number, z0: number, x1: number, z1: number, type: string) => send(state, "BuildRoad", { from: { x: x0, z: z0 }, to: { x: x1, z: z1 }, type });
  X.forEach((x, i) => road(x, Z[0], x, Z[2], i === 1 ? "avenue" : "street"));
  Z.forEach((z) => road(X[0], z, X[2], z, "street"));
  for (const [x, z] of STOPS) send(state, "PlaceStop", { x, z });
  // A kerb stop takes four lines (M6-23), so the most lines a city may hold are written in, as a city saved before the cap holds them.
  state.lines = withLines(
    state.lines,
    Array.from({ length: lines }, (_, i) => ({ id: i, name: `Line ${i + 1}`, colour: i % LINES_BALANCE.colours, buses: 1, made: i, stops: [i % 6, (i + 1) % 6, (i + 2) % 6] })),
  );
  send(state, "SetSpeed", { speed: 0 });
  return state;
}

/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["LINE_TOOL_EVIDENCE_DIR"];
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

/** Looks down on the grid, a little to its east so the panel on the right covers none of it. */
async function look(page: Page): Promise<void> {
  const [x, z] = [4480, 4690];
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + 620, z + 360], [x, g, z]] as const);
  await settle(page);
}

async function moveTo(page: Page, [x, z]: readonly [number, number]): Promise<void> {
  const p = await page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, groundAt(x, z), z] as const);
  await page.mouse.move(p.x, p.y, { steps: 3 });
  await frames(page, 3);
}

async function click(page: Page, at: readonly [number, number]): Promise<void> {
  await moveTo(page, at);
  await page.mouse.down();
  await page.mouse.up();
  await frames(page, 2);
}

const stop = (n: number): readonly [number, number] => STOPS[n] as readonly [number, number];
const advance = (page: Page) => page.evaluate(() => window.cityCouncil.advance(1));

/** Sets the game's speed as the clock's buttons do, with the step that applies it. */
async function setSpeed(page: Page, speed: number): Promise<void> {
  await page.getByRole("group", { name: "Game speed" }).getByRole("button", { name: speed === 0 ? "Pause" : `${speed}x`, exact: true }).click();
  await advance(page);
  await expect(page.locator("#sim-speed")).toHaveText(speed === 0 ? "paused" : `${speed}x`);
}

const lines = (page: Page) =>
  page.evaluate(() => {
    const l = window.cityCouncil.mirror.state?.lines;
    if (!l) return [];
    return Array.from(l.flags).flatMap((f, id) => (f ? [{ id, name: l.names[id] ?? "", colour: l.colour[id] ?? -1, buses: l.buses[id] ?? 0, stops: Array.from(l.stops).slice(l.first[id], (l.first[id] ?? 0) + (l.count[id] ?? 0)) }] : []));
  });
const marks = (page: Page) => page.locator(".line-mark").evaluateAll((els) => els.map((e) => Number(e.getAttribute("data-stop"))));

test("draws a line of four stops, a loop and a line through a stop it places, each in a colour of its own, and manages them in the panel", async ({ page }, testInfo) => {
  await openCity(page, serialize(city()), { query: "webgl&heldclock&preset=low", name: "Lines" });
  await look(page);
  const readout = page.locator("#line-tool-readout");
  const panel = page.locator("#lines-panel");
  const row = (id: number) => page.locator(`#lines-list > [data-line="${id}"]`);
  /** Hops of bus lines drawn on the map. */
  const ribbons = () => page.evaluate(() => document.body.dataset["lineRibbons"]);

  await test.step("four stops clicked in order, drawn as a ribbon, and Enter makes the line", async () => {
    await page.keyboard.press("Comma");
    await expect(page.locator("#line-tool")).toHaveAttribute("aria-pressed", "true");
    await moveTo(page, stop(0));
    await expect(readout.locator(".what")).toHaveText("Start a bus line here");
    for (const n of [0, 1, 2, 3]) await click(page, stop(n));
    await expect.poll(() => marks(page)).toEqual([0, 1, 2, 3]);
    // Out and back: three hops each way.
    await expect.poll(ribbons).toBe("6");
    await expect(readout.locator(".detail")).toContainText("4 stops · ");
    await attach(page, testInfo, "a draft of four stops");
    expect(await lines(page)).toEqual([]);
    await page.keyboard.press("Enter");
    await advance(page);
    await expect.poll(() => lines(page)).toEqual([{ id: 0, name: "Line 1", colour: 0, buses: 1, stops: [0, 1, 2, 3] }]);
    // The line made opens in the panel, drawn on the map.
    await expect(panel).toBeVisible();
    await expect(row(0).locator(".line-row")).toHaveAttribute("aria-expanded", "true");
    await expect(row(0)).toHaveAttribute("data-running", "true");
    await expect(row(0).locator(".line-figures")).toContainText("4 stops · 600 m · 1 bus · wait –");
  });

  await test.step("a click on the first stop closes a loop, and the double click's second press sends it", async () => {
    for (const n of [0, 1, 2, 3, 4, 5]) await click(page, stop(n));
    await moveTo(page, stop(0));
    await expect(readout.locator(".what")).toHaveText("Close the loop");
    const p = await page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [stop(0)[0], groundAt(...stop(0)), stop(0)[1]] as const);
    await page.mouse.dblclick(p.x, p.y);
    await advance(page);
    await expect.poll(async () => (await lines(page))[1]?.stops).toEqual([0, 1, 2, 3, 4, 5, 0]);
    await expect(row(1).locator(".line-figures")).toContainText("6 stops, loop");
    await expect(page.locator("#line-stops .line-loop")).toHaveText("Back to stop 1");
  });

  await test.step("a click on a road with no stop places one, and the line runs through it", async () => {
    await click(page, stop(4));
    await moveTo(page, ON_THE_WAY);
    await expect(readout).toHaveAttribute("data-does", "place");
    await expect(readout.locator(".what")).toHaveText(/^Place stop 2 · \$/);
    await attach(page, testInfo, "placing a stop on the way");
    await click(page, ON_THE_WAY);
    // The next stop is clicked, and Enter pressed, before the sim has answered.
    await click(page, stop(3));
    await page.keyboard.press("Enter");
    await advance(page);
    await expect.poll(() => page.evaluate(() => window.cityCouncil.mirror.state?.stops.flags.length)).toBe(STOPS.length + 1);
    await expect(page.locator("#line-pending")).toBeVisible();
    await advance(page);
    await expect.poll(async () => (await lines(page))[2]?.stops).toEqual([4, 6, 3]);
  });

  await test.step("the three lines have three colours, none picked", async () => {
    expect((await lines(page)).map((l) => l.colour)).toEqual([0, 1, 2]);
    await attach(page, testInfo, "three lines");
  });

  await test.step("Escape drops a draft first, then leaves the tool, then closes the panel", async () => {
    await click(page, stop(0));
    await expect.poll(() => marks(page)).toEqual([0]);
    await page.keyboard.press("Escape");
    await expect.poll(() => marks(page)).toEqual([]);
    await expect(page.locator("#line-tool")).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(page.locator("#line-tool")).toHaveAttribute("aria-pressed", "false");
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    // Nothing is selected on a map with its panel closed.
    await expect.poll(() => marks(page)).toEqual([]);
  });

  await test.step("the Lines button draws every line on the map, none selected, and takes them off again", async () => {
    await expect.poll(ribbons).toBe("0");
    await page.locator("#lines-toggle").click();
    await expect(panel).toBeVisible();
    // Three hops out and back, six round the loop, and two out and back.
    await expect.poll(ribbons).toBe("16");
    // The line made last is still selected, its stops numbered. A second click on its row lets it go.
    await expect.poll(() => marks(page)).toEqual([4, 6, 3]);
    await row(2).locator(".line-row").click();
    await expect.poll(() => marks(page)).toEqual([]);
    await expect.poll(ribbons).toBe("16");
    await attach(page, testInfo, "every line with the panel open");
    await page.locator("#lines-toggle").click();
    await expect.poll(ribbons).toBe("0");
    await page.locator("#lines-toggle").click();
    await expect(panel).toBeVisible();
  });

  await test.step("a line selected is drawn on the map, its stops numbered as the list has them", async () => {
    await row(0).locator(".line-row").click();
    await expect.poll(() => marks(page)).toEqual([0, 1, 2, 3]);
    await expect(page.locator("#line-stops li[data-stop]")).toHaveCount(4);
    await attach(page, testInfo, "a line selected in the panel");
  });

  await test.step("the wait is a dash until a landing, then the morning round trip over the line's buses", async () => {
    await expect(row(0).locator(".line-figures")).toHaveText(/ · wait –$/);
    // Two game days at 1x, then paused again: the next job starts within one, and its last part lands a day later.
    await setSpeed(page, 1);
    await page.evaluate((steps) => window.cityCouncil.advance(steps), 2 * TIME_BALANCE.ticksPerDay);
    await setSpeed(page, 0);
    const landed = () => page.evaluate(() => window.cityCouncil.mirror.state?.linePaths.from[0] ?? -1);
    await expect.poll(landed).toBeGreaterThanOrEqual(0);
    const trip = await page.evaluate(([periods, morning]) => {
      const p = window.cityCouncil.mirror.state?.linePaths;
      if (!p) throw new Error("no city");
      let seconds = 0;
      for (let h = p.hopFirst[0] ?? 0; h < (p.hopFirst[0] ?? 0) + (p.hopCount[0] ?? 0); h++) seconds += p.hopTime[h * periods + morning] ?? 0;
      return seconds;
    }, [TRAFFIC_PERIODS, MORNING_PEAK] as const);
    const text = (seconds: number) => ` · wait ${seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`}`;
    await expect(row(0).locator(".line-figures")).toHaveText(`4 stops · 600 m · 1 bus${text(Math.round(trip))}`);
    // The ribbons are on the paths that landed: as many hops still.
    await expect.poll(ribbons).toBe("16");
    await attach(page, testInfo, "the wait after a landing");
    // A second bus halves it at once, with no landing.
    await page.locator("#line-bus-more").click();
    await advance(page);
    await expect(row(0).locator(".line-figures")).toHaveText(`4 stops · 600 m · 2 buses${text(Math.round(trip / 2))}`);
    await attach(page, testInfo, "the wait with a second bus");
    await page.locator("#line-bus-less").click();
    await advance(page);
    await expect(row(0)).toHaveAttribute("data-buses", "1");
  });

  await test.step("a bus is added and taken off", async () => {
    await expect(page.locator("#line-bus-less")).toBeDisabled();
    await expect(page.locator("#line-bus-more")).toHaveText(/^\+ Add a bus, \$/);
    await page.locator("#line-bus-more").click();
    await advance(page);
    await expect(page.locator("#line-bus-count")).toHaveText("2");
    await expect(row(0)).toHaveAttribute("data-buses", "2");
    // Two presses before the sim answers are two buses.
    await page.locator("#line-bus-more").click();
    await page.locator("#line-bus-more").click();
    await expect.poll(async () => (await advance(page), (await lines(page))[0]?.buses)).toBe(4);
    await page.locator("#line-bus-less").click();
    await page.locator("#line-bus-less").click();
    await expect.poll(async () => (await advance(page), (await lines(page))[0]?.buses)).toBe(2);
    await page.locator("#line-bus-less").click();
    await advance(page);
    await expect(page.locator("#line-bus-count")).toHaveText("1");
  });

  await test.step("renamed in place, and a name another line has is refused with the sim's reason", async () => {
    await page.locator("#line-rename").click();
    await page.locator("#line-name-input").fill("Line 2");
    await page.keyboard.press("Enter");
    await advance(page);
    await expect(page.locator("#line-note")).toHaveText("There is already a line called Line 2");
    // Escape is the field's own: the panel stays.
    await page.keyboard.press("Escape");
    await expect(panel).toBeVisible();
    await page.locator("#line-rename").click();
    await page.locator("#line-name-input").fill("Harbour");
    await page.keyboard.press("Enter");
    await advance(page);
    await expect(row(0).locator(".line-name")).toHaveText("Harbour");
  });

  await test.step("recoloured from the 12", async () => {
    await expect(page.locator(".line-colour")).toHaveCount(LINES_BALANCE.colours);
    await page.getByRole("button", { name: "Pink", exact: true }).click();
    await advance(page);
    await expect(row(0)).toHaveAttribute("data-colour", "6");
  });

  await test.step("a stop dragged down the list, then moved back up with the arrow key", async () => {
    const handle = page.locator("#line-stops li").nth(0).locator(".line-stop-handle");
    const from = await handle.boundingBox();
    const to = await page.locator("#line-stops li").nth(2).boundingBox();
    if (!from || !to) throw new Error("the list is not laid out");
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2, to.y + to.height * 0.8, { steps: 6 });
    await expect(page.locator("#line-stops li").nth(2)).toHaveClass("drop-below");
    await attach(page, testInfo, "dragging a stop in the list");
    await page.mouse.up();
    await advance(page);
    await expect.poll(async () => (await lines(page))[0]?.stops).toEqual([1, 2, 0, 3]);
    await page.locator("#line-stops li").nth(2).locator(".line-stop-handle").press("ArrowUp");
    await advance(page);
    await expect.poll(async () => (await lines(page))[0]?.stops).toEqual([1, 0, 2, 3]);
  });

  await test.step("a stop taken off the line, and Add stops picks the tool up with the line", async () => {
    await page.locator("#line-stops li").nth(1).locator(".line-stop-remove").click();
    await advance(page);
    await expect.poll(async () => (await lines(page))[0]?.stops).toEqual([1, 2, 3]);
    await page.locator("#line-add-stops").click();
    await expect(page.locator("#line-tool")).toHaveAttribute("aria-pressed", "true");
    await click(page, stop(4));
    await expect.poll(() => marks(page)).toEqual([1, 2, 3, 4]);
    await page.keyboard.press("Enter");
    await advance(page);
    await expect.poll(async () => (await lines(page))[0]?.stops).toEqual([1, 2, 3, 4]);
    await expect(page.locator("#line-tool")).toHaveAttribute("aria-pressed", "false");
  });

  await test.step("deleted, once it is confirmed", async () => {
    await page.locator("#line-delete").click();
    await expect(page.locator(".line-confirm")).toContainText("Delete Harbour?");
    await attach(page, testInfo, "asking before a line is deleted");
    await page.locator("#line-delete-no").click();
    await expect(page.locator(".line-confirm")).toHaveCount(0);
    await page.locator("#line-delete").click();
    await page.locator("#line-delete-yes").click();
    await advance(page);
    await expect.poll(async () => (await lines(page)).map((l) => l.id)).toEqual([1, 2]);
    await expect(row(0)).toHaveCount(0);
    await expect.poll(() => marks(page)).toEqual([]);
  });
});

test("the panel with the most lines a city may hold scrolls inside the layout at 1280 by 720, and says why a line does not run", async ({ page }, testInfo) => {
  const state = city(LINES_BALANCE.max);
  // Line 1 runs through stops 0, 1 and 2, and is left with one.
  send(state, "RemoveStop", { stop: 1 });
  send(state, "RemoveStop", { stop: 2 });
  await openCity(page, serialize(state), { query: "webgl&heldclock&preset=low", name: "Lines" });
  await look(page);
  await page.locator("#lines-toggle").click();
  await expect(page.locator("#lines-list > .line")).toHaveCount(LINES_BALANCE.max);
  await expect(page.locator("#lines-count")).toHaveText(`${LINES_BALANCE.max} of ${LINES_BALANCE.max} lines`);
  const first = page.locator('#lines-list > [data-line="0"]');
  await expect(first).toHaveAttribute("data-running", "false");
  await expect(first.locator(".line-why")).toHaveText("Not running: it has one stop left");
  await attach(page, testInfo, "the panel with 64 lines");

  const box = async (selector: string) => {
    const b = await page.locator(selector).boundingBox();
    if (!b) throw new Error(`${selector} is not laid out`);
    return b;
  };
  const column = await box(".right-column");
  const bar = await box(".top-bar");
  const compass = await box(".compass");
  expect(column.y).toBeGreaterThanOrEqual(bar.y + bar.height);
  expect(column.y + column.height).toBeLessThanOrEqual(compass.y);
  expect(column.x + column.width).toBeLessThanOrEqual(1280);
  expect(await page.locator("#lines-panel").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  // The last line is reached by scrolling, and opens there.
  const last = page.locator(`#lines-list > [data-line="${LINES_BALANCE.max - 1}"]`);
  await last.locator(".line-row").click();
  await page.locator("#line-delete").scrollIntoViewIfNeeded();
  const button = await box("#line-delete");
  expect(button.y + button.height).toBeLessThanOrEqual(column.y + column.height);
  await attach(page, testInfo, "the last of 64 lines opened");
  // The dock's tiles stay clear of the cards in the corners.
  const dock = await box(".build-bar .dock");
  const status = await box(".city-status");
  const clock = await box(".game-clock");
  expect(dock.x).toBeGreaterThanOrEqual(status.x + status.width);
  expect(dock.x + dock.width).toBeLessThanOrEqual(clock.x);
});
