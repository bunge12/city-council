// What most spec files need to open a city and wait for the page, in one
// place, so a fix to one of them reaches every spec (issue #227).

import { expect, type Locator, type Page, type Request } from "@playwright/test";
import { serialize, type SimState } from "../packages/sim/src/index";

/** What the page reports about its renderer, as `window.cityCouncil.renderStatus()` returns it. */
export interface RenderStatus {
  backend: string;
  seed: number;
  terrainMs: number;
  buildMs: number;
  readyMs: number;
}

declare const window: {
  cityCouncil: {
    renderStatus(): RenderStatus | null;
    saves: { status: { city: { name: string }; problem: string | null } | null };
    view: Promise<{ flush?: () => void }>;
    mirror?: { state: { tick: number; seed: number } | null };
    loading?: () => unknown;
    readSteps?: () => unknown;
  };
  scrollX: number;
  scrollY: number;
};
declare const document: {
  body: { dataset: Record<string, string | undefined> };
  head: { append(node: unknown): void };
  createElement(tag: "style"): { id: string; textContent: string | null };
  querySelector(selector: string): {
    getAttribute(name: string): string | null;
    getBoundingClientRect(): { x: number; y: number; width: number; height: number };
    remove(): void;
  } | null;
};
declare function requestAnimationFrame(callback: () => void): number;
declare function setTimeout(callback: () => void, ms: number): number;
declare const performance: { now(): number };

/**
 * `url` with the `flush` switch in its query, so the page has
 * `view.flush()` (issue #223). `openPage` and `openCity` add it.
 */
export function withFlush(url: string): string {
  const [path, query = ""] = url.split("?", 2) as [string, string?];
  const rest = query.split("&").filter((p) => p !== "" && p !== "flush");
  return `${path}?${["flush", ...rest].join("&")}`;
}

/** What became of the city file `openCity` last served each page: when Playwright was asked for it and answered (#450). */
const fixtureNotes = new WeakMap<Page, string[]>();

/** Errors and console errors each page has had since `watchErrors` was first called on it, the last few. */
const pageErrors = new WeakMap<Page, string[]>();

/** Starts keeping `page`'s uncaught errors and console errors, for `loadReport`. Calling it again does nothing. */
function watchErrors(page: Page): void {
  if (pageErrors.has(page)) return;
  const kept: string[] = [];
  pageErrors.set(page, kept);
  const keep = (line: string) => {
    kept.push(line.slice(0, 500));
    if (kept.length > 10) kept.shift();
  };
  page.on("pageerror", (error) => keep(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") keep(`console: ${message.text()}`);
  });
  page.on("crash", () => keep("the page crashed"));
  watchWorkers(page);
}

/** What became of each page's worker scripts: asked for, loaded, started, failed or closed, by ms since `since` (#517). */
const workerNotes = new WeakMap<Page, { notes: string[]; since: number; inFlight: Map<Request, number> }>();

/** Clears `page`'s worker notes and times new ones from now. Called right before a `goto`, so they describe the page that stalls. */
function restartWorkerNotes(page: Page): void {
  const kept = workerNotes.get(page);
  if (!kept) return;
  kept.notes.length = 0;
  kept.since = Date.now();
}

/** A worker bundle: `worker-<hash>.js` and `job-worker-<hash>.js` in a build, `worker.ts` and `job-worker.ts` under Vite's dev server. */
const workerScript = /(^|[/-])(job-)?worker[-.][^/]*$/;

/**
 * Starts keeping what happened to `page`'s worker scripts, for
 * `loadReport`: Playwright's requests for each, and the workers it saw
 * start and close. A load that stalls before the worker's first message
 * (#517) then says whether the script was never fetched, was fetched but
 * never ran, or ran and its message was lost. It keeps every request
 * still unanswered too, so a worker fetched but not answering shows
 * whether it waits on an import or is busy (#579).
 */
function watchWorkers(page: Page): void {
  const kept = { notes: [] as string[], since: Date.now(), inFlight: new Map<Request, number>() };
  workerNotes.set(page, kept);
  // Every request, the worker's own imports included: under Vite's dev
  // server worker.ts loads its imports one request at a time, and a worker
  // waiting on one does not answer `evaluate` either (#579).
  page.on("request", (request) => kept.inFlight.set(request, Date.now()));
  page.on("requestfinished", (request) => kept.inFlight.delete(request));
  page.on("requestfailed", (request) => kept.inFlight.delete(request));
  const note = (what: string) => {
    kept.notes.push(`${what} at ${Date.now() - kept.since} ms`);
    if (kept.notes.length > 20) kept.notes.shift();
  };
  const name = (url: string) => new URL(url).pathname.split("/").pop() ?? url;
  const isWorkerScript = (url: string) => workerScript.test(new URL(url).pathname);
  page.on("request", (request) => {
    if (isWorkerScript(request.url())) note(`${name(request.url())} asked for`);
  });
  page.on("requestfinished", (request) => {
    if (isWorkerScript(request.url())) note(`${name(request.url())} loaded`);
  });
  page.on("requestfailed", (request) => {
    if (isWorkerScript(request.url())) note(`${name(request.url())} failed (${request.failure()?.errorText ?? "no reason"})`);
  });
  page.on("worker", (worker) => {
    note(`${name(worker.url())} started`);
    worker.on("close", () => note(`${name(worker.url())} closed`));
  });
}

/**
 * Whether each of the page's workers answers a question within a few
 * seconds (#517). A worker that does not is either busy or still waiting
 * for one of its module imports: both leave `evaluate` unanswered (#579),
 * so `unanswered` in the report tells them apart.
 */
async function workersAnswer(page: Page): Promise<string[]> {
  return Promise.all(
    page.workers().map(async (worker) => {
      const url = new URL(worker.url()).pathname.split("/").pop() ?? worker.url();
      const answered = worker.evaluate(() => "answers").catch((error: unknown) => `could not be asked (${error instanceof Error ? error.message : String(error)})`);
      const stuck = new Promise<string>((resolve) => {
        const timer = setTimeout(() => resolve("did not answer within 5 s"), 5_000);
        void answered.finally(() => clearTimeout(timer));
      });
      return `${url} ${await Promise.race([answered, stuck])}`;
    }),
  );
}

/** The page's requests still without an answer, oldest first, by ms since the last `goto`: the first few. */
function unansweredRequests(page: Page): string[] | null {
  const kept = workerNotes.get(page);
  if (!kept) return null;
  const waiting = [...kept.inFlight].sort((a, b) => a[1] - b[1]);
  const shown = waiting.slice(0, 15).map(([request, at]) => {
    const url = new URL(request.url());
    return `${url.origin === "null" ? request.url().slice(0, 80) : url.pathname} asked for at ${at - kept.since} ms`;
  });
  return waiting.length > shown.length ? [...shown, `and ${waiting.length - shown.length} more`] : shown;
}

/**
 * What the page says about its load: the body's data flags (the loading
 * stages it passed, whether the worker reported on saves, whether the city
 * is open in another tab, buildings pending), the save status, the mirror's
 * tick, the steps of reading the save, whether the fixture was served,
 * what became of its worker scripts, whether each worker answers now,
 * the requests still unanswered, and the errors it had. For a `ready` that timed out, so the CI log
 * shows where the load stopped without the trace, which the artifact store
 * may not let a session download (issues #432 and #447). A page whose main
 * thread is stuck cannot answer, and says so after a few seconds.
 */
export async function loadReport(page: Page): Promise<string> {
  const errors = pageErrors.get(page) ?? [];
  const asked = page
    .evaluate(() => {
      const council = window.cityCouncil as typeof window.cityCouncil | undefined;
      const status = council?.saves.status ?? null;
      return {
        flags: { ...document.body.dataset },
        saves: status,
        mirror: council?.mirror?.state ? { tick: council.mirror.state.tick, seed: council.mirror.state.seed } : null,
        loading: council?.loading?.() ?? null,
        readSteps: council?.readSteps?.() ?? null,
      };
    })
    .then((found) => JSON.stringify({ ...found, fixture: fixtureNotes.get(page) ?? null }))
    .catch((error: unknown) => `the page could not be asked (${error instanceof Error ? error.message : String(error)})`);
  const stuck = new Promise<string>((resolve) => {
    const timer = setTimeout(() => resolve("the page did not answer within 10 s, so its main thread is stuck"), 10_000);
    void asked.finally(() => clearTimeout(timer));
  });
  const [found, answers] = await Promise.all([Promise.race([asked, stuck]), workersAnswer(page)]);
  const workers = JSON.stringify({ seen: workerNotes.get(page)?.notes ?? null, now: answers, unanswered: unansweredRequests(page) });
  return `${found}; workers: ${workers}; errors: ${errors.length > 0 ? errors.join(" | ") : "none"}`;
}

/**
 * How long the page may take, once its map and nearest buildings are built, to
 * build its preset's shaders and the rest of the start view behind the
 * loading screen. In software that is a second at Low and minutes at High,
 * so this only stops a hang.
 */
const FINISH_TIMEOUT_MS = 300_000;

/**
 * Waits until the loading screen is down and the start view drawn at the
 * page's preset. `timeout` is for the map and the nearest buildings; the rest has
 * `FINISH_TIMEOUT_MS`. A timeout says where the load stopped (`loadReport`).
 */
export async function ready(page: Page, timeout = 60_000): Promise<void> {
  watchErrors(page);
  try {
    await page.waitForFunction(() => document.body.dataset["mapDrawn"] === "true", null, { timeout });
    await page.waitForFunction(() => document.body.dataset["renderReady"] === "true", null, { timeout: FINISH_TIMEOUT_MS });
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
    error.message = `${error.message}\nThe page when the wait gave up: ${await loadReport(page)}`;
    throw error;
  }
}

/** Waits until the city has loaded: the sim's tick is on screen and the worker has reported on saves. */
export async function cityLoaded(page: Page, timeout = 60_000): Promise<void> {
  await expect(page.locator("#sim-tick")).toHaveText(/^\d+$/, { timeout });
  await page.waitForFunction(() => document.body.dataset["saveLoaded"] === "true", null, { timeout });
}

/** Waits until the city has loaded and the page has drawn it: `cityLoaded`, then `ready`. */
export async function cityReady(page: Page, timeout = 60_000): Promise<void> {
  await cityLoaded(page, timeout);
  await ready(page, timeout);
}

/** Hides the import and storage notes, which would cover the map in screenshots. A reload brings them back. */
export async function hideNotes(page: Page): Promise<void> {
  await page.addStyleTag({ content: ".notes { display: none !important; }" });
}

/** The page's render status, which it has once `ready`. */
export async function renderStatus(page: Page): Promise<RenderStatus> {
  const status = await page.evaluate(() => window.cityCouncil.renderStatus());
  if (!status) throw new Error("render status missing after ready");
  return status;
}

/** Goes to `url` and waits until the page is `ready`, then returns its render status. */
export async function openPage(page: Page, url = "./", timeout = 60_000): Promise<RenderStatus> {
  watchErrors(page);
  restartWorkerNotes(page);
  await page.goto(withFlush(url));
  await ready(page, timeout);
  return renderStatus(page);
}

export interface OpenCityOptions {
  /** Flags for the page's address, such as `webgl&debug`. A leading `/` or `?` is dropped. */
  query?: string;
  /** The city's name. The file is `<name>.city`, which the city is named after, as on import. */
  name?: string;
  /** Also waits until the graphics preset has settled. */
  presetSettled?: boolean;
  /** Leaves the notes over the map. They are hidden by default, so screenshots show the map. */
  notes?: boolean;
  timeout?: number;
}

/** Numbers the addresses fixtures are served at, so each is answered once and two never mix. */
let served = 0;

/** By page, the fixtures `openCity` has yet to serve it, by address, and what to note when each is asked for. */
const unserved = new WeakMap<Page, Map<string, { bytes: Uint8Array; note: (what: string) => void }>>();

/**
 * The fixtures waiting for `page`, served by one route that stays on for
 * the page's life (#569). A route of its own for each fixture, taken off
 * once it answered, turned the page's request interception off between
 * fixtures and on again for the next: with the job worker's helpers, a
 * worker started by a worker, the third page load's fetch of its fixture
 * then went past the route to the dev server, which answered with the page.
 */
async function fixtureRoute(page: Page): Promise<Map<string, { bytes: Uint8Array; note: (what: string) => void }>> {
  const known = unserved.get(page);
  if (known) return known;
  const waiting = new Map<string, { bytes: Uint8Array; note: (what: string) => void }>();
  unserved.set(page, waiting);
  await page.route("**/e2e-fixture/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const address = [...waiting.keys()].find((a) => path.endsWith(`/${a}`));
    const fixture = address === undefined ? undefined : waiting.get(address);
    if (address === undefined || !fixture) {
      await route.fallback();
      return;
    }
    waiting.delete(address);
    fixture.note(`${fixture.bytes.byteLength} bytes asked for`);
    try {
      await route.fulfill({ body: Buffer.from(fixture.bytes), contentType: "application/octet-stream" });
      fixture.note("answered");
    } catch (error) {
      fixture.note(`not answered (${error instanceof Error ? error.message : String(error)})`);
      throw error;
    }
  });
  return waiting;
}

/**
 * Opens `city` in one page load and waits until it is drawn. The page's
 * `?load=` address names a city file that the page's fixture route
 * (`fixtureRoute`) answers with the fixture's bytes once, and the worker stores and opens it in place of any other,
 * as an import does but without the import's reload. Only city-file.spec.ts
 * and the M0 walkthrough still import through `#import-file`, since there
 * the import is what is tested. Returns the
 * render backend.
 */
export async function openCity(page: Page, city: SimState | Uint8Array, options: OpenCityOptions = {}): Promise<string> {
  const { query = "webgl", name = "Fixture", presetSettled = false, notes = false, timeout = 60_000 } = options;
  const bytes = city instanceof Uint8Array ? city : serialize(city);
  // Relative to the page, so it works under a base path such as GitHub Pages'.
  const address = `e2e-fixture/${++served}/${encodeURIComponent(name)}.city`;
  const answers: string[] = [];
  fixtureNotes.set(page, answers);
  const started = Date.now();
  const note = (what: string) => void answers.push(`${what} at ${Date.now() - started} ms`);
  (await fixtureRoute(page)).set(address, { bytes, note });
  const flags = query.replace(/^\/?\??/, "");
  watchErrors(page);
  restartWorkerNotes(page);
  await page.goto(withFlush(`./?${flags ? `${flags}&` : ""}load=${encodeURIComponent(address)}`));
  await ready(page, timeout);
  // A file that could not be had opens the tab's usual city with a note, so check it was this one.
  await page.waitForFunction(() => document.body.dataset["saveLoaded"] === "true", null, { timeout });
  const opened = await page.evaluate(() => window.cityCouncil.saves.status);
  if (opened?.problem) throw new Error(`the fixture did not open: ${opened.problem}`);
  const named = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( \\d+)?$`);
  if (!named.test(opened?.city.name ?? "")) throw new Error(`opened "${opened?.city.name}", not the fixture "${name}"`);
  if (presetSettled) await page.waitForFunction(() => document.body.dataset["presetSettled"] === "true", null, { timeout });
  if (!notes) await hideNotes(page);
  return (await renderStatus(page)).backend;
}

/** Waits until the building layer has read every chunk from the mirror and draws `count` buildings. */
export async function buildingsDrawn(page: Page, count: number, timeout = 120_000): Promise<void> {
  await page.waitForFunction(
    (count) => document.body.dataset["buildingsPending"] === "0" && document.body.dataset["buildingsDrawn"] === String(count),
    count,
    { timeout },
  );
}

/** Resolves after `n` animation frames. */
export async function frames(page: Page, n = 2): Promise<void> {
  await page.evaluate(
    (n) =>
      new Promise<void>((r) => {
        const step = (left: number) => (left <= 0 ? r() : requestAnimationFrame(() => step(left - 1)));
        step(n);
      }),
    n,
  );
}

export interface SettleOptions {
  timeout?: number;
}

/**
 * Builds everything the camera needs now and waits until the canvas says
 * every build queue is empty (issue #223): buildings read and in the form
 * they want with no fade under way, the forms kept for a zoom built, the
 * decoration in range and the overlay's cells while it is shown. The page
 * builds chunks a few a frame within a budget, and in software WebGL a frame
 * takes a second or more, so `view.flush()`, which `openPage` and `openCity`
 * switch on, builds them all at once instead. If a delta from the sim marks
 * chunks again, it flushes again. Usually the first flush settles it.
 * building-lod.spec.ts keeps one test that fills a scene through the budget.
 */
export async function settle(page: Page, options: SettleOptions = {}): Promise<void> {
  const { timeout = 120_000 } = options;
  // One round trip: the page answers between frames of a second or more, and a `waitForFunction` costs several.
  const settled = await page.evaluate(async (timeout) => {
    const view = await window.cityCouncil.view;
    if (!view.flush) throw new Error("the page has no view.flush(): open it with openPage, openCity or withFlush(url)");
    const canvas = document.querySelector("#view");
    const end = performance.now() + timeout;
    for (;;) {
      // Always, even when the queues look empty: right after a camera move they still describe the last frame's view.
      view.flush();
      if (canvas?.getAttribute("data-render-settled") === "true") return true;
      if (performance.now() > end) return false;
      await new Promise<void>((r) => setTimeout(r, 250));
    }
  }, timeout);
  if (!settled) throw new Error(`the view did not settle in ${timeout} ms`);
}

/** Waits, without flushing, until the per-frame budget has built every pending chunk: the path players get. */
export async function settleThroughFrames(page: Page, timeout = 120_000): Promise<void> {
  // The signal is set after each frame, so one drawn after the camera moved.
  await frames(page, 2);
  await page.waitForFunction(() => document.querySelector("#view")?.getAttribute("data-render-settled") === "true", null, { timeout });
}

/**
 * The canvas without the UI over it. A screenshot of the page clipped to the
 * canvas, not of the canvas element: an element screenshot first waits for
 * the element to hold still over animation frames, which in software
 * rendering took 13 to 18 s against about 7 s for the page (#145, #217).
 *
 * Every call into the page waits for the frame being drawn, about a second
 * in software WebGL at Balanced, so the shot makes as few as it can (issue
 * #726). `page.screenshot` hides the caret in every frame, reads the layout
 * and puts the page back around its capture, and a locator's `boundingBox`
 * took 11 to 13 s at Balanced on its own: a forest edge at Balanced took
 * 32 s to shoot, and #717's canopy trees, which doubled a frame's cost, pushed
 * two evidence specs, since retired (#750), past their limits. Now
 * one evaluate hides the UI and measures the canvas, the DevTools protocol's
 * `Page.captureScreenshot` (what `page.screenshot` calls) takes the picture,
 * and one evaluate shows the UI again: about 10 s for the same shot. The
 * pixels are the same, at the device's scale as `page.screenshot` gives them,
 * and the canvas shows no caret to hide.
 */
export async function canvasShot(page: Page): Promise<Buffer> {
  // One round trip hides the UI and measures the canvas, where addStyleTag and a locator's boundingBox took several.
  const box = await page.evaluate(() => {
    const hide = document.createElement("style");
    hide.id = "canvas-shot-hide-ui";
    hide.textContent = "#ui { display: none !important; }";
    document.head.append(hide);
    const rect = document.querySelector("#view")?.getBoundingClientRect();
    return rect ? { x: rect.x + window.scrollX, y: rect.y + window.scrollY, width: rect.width, height: rect.height } : null;
  });
  try {
    if (!box) throw new Error("the canvas is not on the page");
    const cdp = await page.context().newCDPSession(page);
    try {
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png", clip: { ...box, scale: 1 } });
      return Buffer.from(data, "base64");
    } finally {
      await cdp.detach();
    }
  } finally {
    await page.evaluate(() => document.querySelector("#canvas-shot-hide-ui")?.remove());
  }
}

/**
 * Holds the map's drawing, or lets it draw again, and says whether it was
 * held before. Only the GPU's draw call stops: each frame the page still
 * moves the camera, runs the tools and builds the overlays' and buildings'
 * chunks, and the canvas keeps showing the last frame drawn.
 *
 * On software WebGPU a frame at Balanced or High costs about 4 s, and the GPU
 * runs two or three frames behind the page. Every click waits for two
 * frames to see its button hold still, and a screenshot waits for the
 * queue behind it: 35 to 41 s a picture in the M2 walkthrough, where it took
 * about 14 s with drawing held after the frame to show. The M2 walkthrough
 * fell past its 20 minute limit that way on EPYC 7763 runners (#724).
 */
export async function holdDrawing(page: Page, held: boolean): Promise<boolean> {
  return page.evaluate(async (held) => {
    const w = window as unknown as { cityCouncil: { view: Promise<{ renderer: { render: unknown } }> }; heldRender?: unknown };
    const { renderer } = await w.cityCouncil.view;
    const was = w.heldRender !== undefined;
    if (held && !was) {
      w.heldRender = renderer.render;
      renderer.render = () => undefined;
    } else if (!held && was) {
      renderer.render = w.heldRender;
      delete w.heldRender;
    }
    return was;
  }, held);
}

/** The settings menu under the top bar's Settings button (issue #332), opened if it is closed. */
export async function openSettings(page: Page): Promise<Locator> {
  const menu = page.getByRole("region", { name: "Settings", exact: true });
  if (!(await menu.isVisible())) await page.locator("#settings-toggle").click();
  await expect(menu).toBeVisible();
  return menu;
}

/** Presses one of the settings menu's panel buttons, opening the menu first if it is closed. */
export async function settingsButton(page: Page, name: "City" | "Log" | "Debug"): Promise<void> {
  const menu = await openSettings(page);
  await menu.getByRole("button", { name, exact: true }).click();
}

/**
 * Overlay `id`'s button, with the list under Info views open so it can be
 * clicked (#669): a pick shuts the list again.
 */
export async function overlayButton(page: Page, id: "landValue" | "budget" | "traffic" | "transit"): Promise<Locator> {
  const info = page.locator("#info-views");
  if ((await info.getAttribute("aria-expanded")) !== "true") await info.click();
  return page.locator(`#overlay-${id}`);
}
