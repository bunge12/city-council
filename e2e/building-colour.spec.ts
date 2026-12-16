import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { canvasShot, openCity, settle } from "./helpers";
import { LAB_PAGE, OUT, labBackend, query, type BACKENDS } from "./look-lab";
import { DOWNTOWN, GATE, labCityFile, pausedFile } from "./look-lab-city";
import { decodePng } from "./png";

// M5.5-14 (#667): a building keeps its colour as the camera pulls back. The
// lab city's downtown, from a camera at each switch between the levels of
// detail (building-lod.ts): the full models and the simplified ones at the
// top of the street band, the simplified models and the boxes in the
// district band, and the boxes and the flat blocks at the foot of the city
// band. At each, the same camera draws every chunk in each of the two forms
// (the view's `forceBuildingForm`), and each downtown building's mean colour
// on screen, over the pixels the bulldozer would pick it at, is held within
// `LIMITS` of the other form's, over the median building and nine in ten. Its pixels are its drawn box's in each form,
// so a block on the ground and the box it stands for are each measured where
// they are drawn. In the evidence project, headed, as the look lab: a
// headless page's screenshots leave out a WebGPU canvas.

declare const window: {
  cityCouncil: {
    view: Promise<{ forceBuildingForm(form: Form | null): void; buildingTop(id: number): { x: number; y: number; z: number } | null }>;
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; pickBuildingAt(sx: number, sy: number): number; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};

declare const document: { body: { dataset: Record<string, string | undefined> }; querySelector(s: string): { clientWidth: number; clientHeight: number } | null };

type Form = "full" | "simple" | "box" | "flat";
type Vec3 = readonly [number, number, number];

test.use(LAB_PAGE);

/** A building is compared once each form gives it at least this many samples. */
const SAMPLES = 12;

/**
 * How far a building's mean colour may move across each switch, as the length of the difference of its two means in
 * sRGB bytes: the median building's, and the one nine in ten stay within. Each is about what the switch moved on
 * `main` before M5.5-14 (#667), where that was already close, and what it moves now where M5.5-14 brought it in: the
 * blocks' median was 140, every block in its zone's colour. The boxes cannot keep a tower's parapets and crowns, and
 * a block keeps neither the shadows nor the occlusion the boxes give each other, so a few buildings move further:
 * the worst is reported, not held.
 *
 * The box-flat median is 35, not 25, since #812 (#838) widened streets to 12 m: downtown regrew on narrower blocks,
 * 43 buildings where there were 64, and a different building stands on most lots. Its median went from 18.5 to 25.7
 * at High with no change to how a box or a block is drawn (#843). The figure is the same on every runner, and a
 * building's own move ranges from 2 to 118, so a median over 43 of them shifts with which buildings grow where. 35
 * still holds a block to its building's colour, far under the zones' 140.
 */
const LIMITS: Record<string, { median: number; p90: number }> = {
  "full-simple": { median: 8, p90: 15 },
  "simple-box": { median: 10, p90: 20 },
  "box-flat": { median: 35, p90: 80 },
};

const midZ = (DOWNTOWN.z0 + DOWNTOWN.z1) / 2;
/** A camera `height` metres up, south-east of downtown's middle and as far back as high, at 55 degrees as the rig opens. */
const from = (height: number): { position: Vec3; target: Vec3 } => ({
  position: [GATE.x + height * 0.42, height, midZ + height * 0.56],
  target: [GATE.x, 0, midZ],
});

/** Each switch: the camera at it, the two forms it changes between, and every how many CSS pixels each way the picture is sampled. */
const SWITCHES: { name: string; height: number; forms: [Form, Form]; step: number }[] = [
  { name: "full-simple", height: 450, forms: ["full", "simple"], step: 3 },
  { name: "simple-box", height: 1500, forms: ["simple", "box"], step: 2 },
  { name: "box-flat", height: 3100, forms: ["box", "flat"], step: 1 },
];
/** How high downtown's towers reach, metres, for the part of the screen it covers. */
const TOWERS = 250;

interface Means {
  /** Mean sRGB colour and sample count of each building. */
  byId: Map<number, { r: number; g: number; b: number; n: number; x0: number; y0: number; x1: number; y1: number }>;
}

/** Each downtown building's mean colour, in the form the view draws now, from the picture `png`. */
async function means(page: Page, png: Buffer, step: number): Promise<Means> {
  const image = decodePng(png);
  const picks = await page.evaluate(
    async ({ step, box, towers }) => {
      const cam = await window.cityCouncil.camera;
      const view = await window.cityCouncil.view;
      const w = document.querySelector("#view")?.clientWidth ?? 0;
      const h = document.querySelector("#view")?.clientHeight ?? 0;
      // Only the part of the screen downtown and its towers cover.
      let x0 = w;
      let x1 = 0;
      let y0 = h;
      let y1 = 0;
      for (const x of [box.x0, box.x1]) {
        for (const z of [box.z0, box.z1]) {
          for (const y of [0, towers]) {
            const p = cam.project(x, y, z);
            x0 = Math.min(x0, p.x);
            x1 = Math.max(x1, p.x);
            y0 = Math.min(y0, p.y);
            y1 = Math.max(y1, p.y);
          }
        }
      }
      const out: number[] = [];
      const inside = new Map<number, boolean>();
      for (let y = Math.max(0, Math.floor(y0)); y < Math.min(h, y1); y += step) {
        for (let x = Math.max(0, Math.floor(x0)); x < Math.min(w, x1); x += step) {
          const id = cam.pickBuildingAt(x, y);
          let keep = inside.get(id);
          if (keep === undefined) {
            const top = id >= 0 ? view.buildingTop(id) : null;
            keep = !!top && top.x >= box.x0 && top.x <= box.x1 && top.z >= box.z0 && top.z <= box.z1;
            inside.set(id, keep);
          }
          if (keep) out.push(id, x, y);
        }
      }
      return out;
    },
    { step, box: DOWNTOWN, towers: TOWERS },
  );
  const byId: Means["byId"] = new Map();
  for (let k = 0; k + 2 < picks.length; k += 3) {
    const id = picks[k] ?? -1;
    const x = picks[k + 1] ?? 0;
    const y = picks[k + 2] ?? 0;
    const at = (y * image.width + x) * 4;
    const m = byId.get(id) ?? { r: 0, g: 0, b: 0, n: 0, x0: x, y0: y, x1: x, y1: y };
    m.x0 = Math.min(m.x0, x);
    m.y0 = Math.min(m.y0, y);
    m.x1 = Math.max(m.x1, x);
    m.y1 = Math.max(m.y1, y);
    m.r += image.rgba[at] ?? 0;
    m.g += image.rgba[at + 1] ?? 0;
    m.b += image.rgba[at + 2] ?? 0;
    m.n++;
    byId.set(id, m);
  }
  for (const m of byId.values()) {
    m.r /= m.n;
    m.g /= m.n;
    m.b /= m.n;
  }
  return { byId };
}

function keep(testInfo: TestInfo, file: string, picture: Buffer): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/${file}`, picture);
  return testInfo.attach(file, { path: `${OUT}/${file}`, contentType: "image/png" });
}

const RUNS: { backend: (typeof BACKENDS)[number]; preset: string }[] = [
  ...["low", "balanced", "high"].map((preset) => ({ backend: labBackend("webgl2"), preset })),
  { backend: labBackend("webgpu"), preset: "high" },
];

for (const { backend, preset } of RUNS) {
  test(`downtown keeps its colours across the levels of detail at ${preset} on ${backend.name}`, async ({ page }, testInfo) => {
    // Stops a hang: on WebGPU in software the lab city opens and draws in a few minutes on a slow runner.
    test.setTimeout(15 * 60_000);
    const { bytes } = pausedFile(labCityFile().bytes);
    const opened = await openCity(page, bytes, { query: query(backend, preset), name: "Colours", timeout: 180_000 });
    expect(opened).toBe(backend.name);
    await page.waitForFunction(() => document.body.dataset["presetSettled"] === "true", null, { timeout: 300_000 });
    const report: string[] = [];
    for (const s of SWITCHES) {
      const { position, target } = from(s.height);
      await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [position, target] as const);
      const shot: Means[] = [];
      for (const form of s.forms) {
        await page.evaluate(async (f) => (await window.cityCouncil.view).forceBuildingForm(f), form);
        await settle(page);
        const png = await canvasShot(page);
        await keep(testInfo, `colour-${s.name}-${form}-${preset}-${backend.name}.png`, png);
        shot.push(await means(page, png, s.step));
      }
      const [a, b] = shot as [Means, Means];
      const moved: number[] = [];
      /** The mean of the second form's colour less the first's, for the report: whether one reads lighter or darker. */
      const bias = [0, 0, 0];
      let worst = { id: -1, d: 0 };
      for (const [id, m] of a.byId) {
        const o = b.byId.get(id);
        if (m.n < SAMPLES || !o || o.n < SAMPLES) continue;
        const d = Math.hypot(m.r - o.r, m.g - o.g, m.b - o.b);
        moved.push(d);
        bias[0] = (bias[0] ?? 0) + o.r - m.r;
        bias[1] = (bias[1] ?? 0) + o.g - m.g;
        bias[2] = (bias[2] ?? 0) + o.b - m.b;
        if (d > worst.d) worst = { id, d };
      }
      moved.sort((x, y) => x - y);
      const median = moved[Math.floor(moved.length / 2)] ?? 0;
      const p90 = moved[Math.floor(moved.length * 0.9)] ?? 0;
      const at = await page.evaluate(async (id) => (await window.cityCouncil.view).buildingTop(id), worst.id);
      const wa = a.byId.get(worst.id);
      const wb = b.byId.get(worst.id);
      const where = (m: typeof wa) => (m ? `${m.x0},${m.y0} to ${m.x1},${m.y1} rgb ${[m.r, m.g, m.b].map(Math.round).join(" ")}` : "");
      const shift = bias.map((c) => (c / Math.max(1, moved.length)).toFixed(1)).join(", ");
      report.push(`${s.name}: ${moved.length} buildings, median ${median.toFixed(1)}, 90th percentile ${p90.toFixed(1)}, worst ${worst.d.toFixed(1)} (building ${worst.id} at ${at ? `${Math.round(at.x)}, ${Math.round(at.y)}, ${Math.round(at.z)}` : "?"}), ${s.forms[1]} less ${s.forms[0]} ${shift}; worst ${s.forms[0]} ${where(wa)}, ${s.forms[1]} ${where(wb)}`);
      console.log(`building colour at ${preset} on ${backend.name}: ${report.at(-1)}`);
      expect.soft(moved.length, `${s.name}: downtown buildings seen in both forms`).toBeGreaterThan(10);
      const limit = LIMITS[s.name] ?? { median: 0, p90: 0 };
      expect.soft(median, `${s.name}: the median building's colour across the switch`).toBeLessThanOrEqual(limit.median);
      expect.soft(p90, `${s.name}: the colour nine buildings in ten stay within across the switch`).toBeLessThanOrEqual(limit.p90);
    }
    await page.evaluate(async () => (await window.cityCouncil.view).forceBuildingForm(null));
    await testInfo.attach("colours across the switches", { body: report.join("\n"), contentType: "text/plain" });
  });
}
