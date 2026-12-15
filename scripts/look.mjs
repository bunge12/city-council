// `pnpm look` (M5.5-01, #654): runs the look lab (e2e/look-lab*.spec.ts) and
// writes one HTML contact sheet of its pictures, test-results/look-lab/index.html,
// beside them. A look pull request publishes that folder as its browser
// evidence.
//
//   pnpm look                        the lab on both backends, and the sheet
//   pnpm look --before main          the same at `main` too, each picture beside its counterpart
//   pnpm look --backend webgl2       one backend only, which is much quicker
//   pnpm look --sheet-only           the sheet from the pictures already there
//   pnpm look --look slice           every page opened with `look=slice` (M5.5-02); with --before, the before is not
//
// `--before <ref>` checks the commit out in a worktree, installs it, runs
// its own lab there, and puts its pictures in test-results/look-lab/before/.
// The ref needs the lab, so it is a commit since #654. The sheet pairs the
// pictures by file name, `<scene>-<camera>-<preset>-<backend>.png`, and
// sets each figure from figures.json beside its counterpart.
//
// The lab runs headed: on Linux without a display it runs under
// `xvfb-run -a`, as CI does. It starts its own dev server on port 5173 and
// will not run while another holds that port: Playwright would draw from
// that server, whatever checkout it serves. Stop `pnpm dev` first. Compare
// with `origin/main` rather than `main` when the local branch may be behind.

import { spawnSync } from "node:child_process";
import { createConnection } from "node:net";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(new URL("..", import.meta.url).pathname);
const OUT = join(root, "test-results", "look-lab");
const PRESETS = ["low", "balanced", "high"];
const BACKENDS = ["webgpu", "webgl2"];

function parse(argv) {
  const options = { before: null, backend: null, look: null, sheetOnly: false };
  for (let k = 0; k < argv.length; k++) {
    const arg = argv[k];
    if (arg === "--before") options.before = argv[++k] ?? null;
    else if (arg === "--backend") options.backend = argv[++k] ?? null;
    else if (arg === "--look") options.look = argv[++k] ?? null;
    else if (arg === "--sheet-only") options.sheetOnly = true;
    else throw new Error(`unknown argument ${arg}; see scripts/look.mjs`);
  }
  if (options.before === "") throw new Error("--before needs a commit, branch or tag");
  if (options.look === "") throw new Error("--look needs a name, such as slice");
  if (options.backend !== null && !BACKENDS.includes(options.backend)) throw new Error(`--backend is one of ${BACKENDS.join(", ")}`);
  return options;
}

// Ctrl+C reaches the child as well. With a handler this process lives on to see the child stop, and to remove
// the worktree in runBefore's `finally`, rather than leave it registered and a whole checkout in the temp folder.
process.on("SIGINT", () => undefined);
process.on("SIGTERM", () => undefined);

/** Runs `command` with its output on this terminal, and returns its exit status. Throws when it was stopped by a signal. */
function run(command, args, options = {}) {
  console.log(`look: ${[command, ...args].join(" ")}${options.cwd ? ` (in ${options.cwd})` : ""}`);
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.signal || result.status === 130 || result.status === 143) throw new Error(`${command} was stopped`);
  return result.status ?? 1;
}

/** Whether something answers on localhost:`port`. */
function portBusy(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "localhost", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/** Runs the lab in checkout `cwd`, its pictures to `out`, with `look` in every address when given. Returns Playwright's exit status: a picture drawn twice that differed fails it, and the pictures are still there. */
function runLab(cwd, out, backend, look = null) {
  const playwright = ["exec", "playwright", "test", "--project", "evidence", "--no-deps", "--workers=1", "look-lab", ...(backend ? ["-g", `on ${backend}`] : [])];
  const headless = process.platform === "linux" && !process.env.DISPLAY;
  // Only the dev server: the lab does not use the production build, which takes minutes to make.
  const env = { ...process.env, LOOK_LAB_DIR: out, E2E_DEV_SERVER_ONLY: "1", ...(look ? { LOOK_LAB_LOOK: look } : {}) };
  return headless ? run("xvfb-run", ["-a", "pnpm", ...playwright], { cwd, env }) : run("pnpm", playwright, { cwd, env });
}

/** The lab at `ref`, in a worktree of its own, its pictures left in a fresh folder whose path is returned. */
function runBefore(ref, backend) {
  // A worktree left by a run stopped some other way is forgotten first.
  run("git", ["worktree", "prune"], { cwd: root });
  const tree = mkdtempSync(join(tmpdir(), "look-before-"));
  const out = mkdtempSync(join(tmpdir(), "look-before-pictures-"));
  let added = false;
  try {
    if (run("git", ["worktree", "add", "--detach", tree, ref], { cwd: root }) !== 0) throw new Error(`could not check out ${ref}`);
    added = true;
    // One spec file until #711 split it in four, look-lab-<preset>.spec.ts and look-lab-scale.spec.ts, and #782 split Balanced and High by backend.
    if (!existsSync(join(tree, "e2e", "look-lab.spec.ts")) && !existsSync(join(tree, "e2e", "look-lab.ts"))) throw new Error(`${ref} has no look lab (e2e/look-lab.spec.ts): pick a commit since #654`);
    if (run("pnpm", ["install", "--frozen-lockfile"], { cwd: tree }) !== 0) throw new Error(`pnpm install failed at ${ref}`);
    const status = runLab(tree, out, backend);
    if (status !== 0) console.warn(`look: the lab at ${ref} failed (exit ${status}); the sheet uses the pictures it took`);
    return out;
  } catch (error) {
    rmSync(out, { recursive: true, force: true });
    throw error;
  } finally {
    if (added) spawnSync("git", ["worktree", "remove", "--force", tree], { cwd: root, stdio: "inherit" });
    rmSync(tree, { recursive: true, force: true });
  }
}

const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function readFigures(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, "figures.json"), "utf8"));
  } catch {
    return { scenes: {}, pictures: [] };
  }
}

const MB = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const count = (n) => Number(n).toLocaleString("en-US");

/** One figure, and with a before, what it was and the change. */
function figure(name, now, was, format) {
  if (now === undefined) return "";
  const change = was === undefined || was === now ? "" : ` <span class="${now > was ? "up" : "down"}">(was ${format(was)})</span>`;
  return `<span>${name} ${format(now)}${change}</span>`;
}

function figuresLine(now, was) {
  if (!now) return "";
  return `<div class="figures">${[
    figure("passes", now.passes, was?.passes, String),
    figure("full-screen", now.fullScreenPasses, was?.fullScreenPasses, String),
    figure("targets", now.renderTargetBytes, was?.renderTargetBytes, MB),
    figure("draws", now.drawCalls, was?.drawCalls, count),
    figure("triangles", now.triangles, was?.triangles, count),
    figure("cars", now.cars, was?.cars, String),
    figure("changed drawn again", now.againPixels, was?.againPixels, (n) => `${n} px`),
  ].join("")}</div>`;
}

/** The HTML contact sheet of the pictures in OUT, and with `before` those in OUT/before beside them. */
function sheet(before, look) {
  const after = readFigures(OUT);
  const was = before ? readFigures(join(OUT, "before")) : null;
  const byFile = new Map(after.pictures.map((p) => [p.file, p]));
  const wasByFile = new Map((was?.pictures ?? []).map((p) => [p.file, p]));
  const files = new Set(readdirSync(OUT).filter((f) => /^[a-z0-9]+-[a-z0-9]+-(low|balanced|high)-(webgpu|webgl2)\.png$/.test(f)));
  const beforeFiles = new Set(before && existsSync(join(OUT, "before")) ? readdirSync(join(OUT, "before")).filter((f) => f.endsWith(".png")) : []);
  const scenes = { ...(was?.scenes ?? {}), ...after.scenes };
  // Cameras in the lab's order, as figures.json lists its scenes, then any picture it does not name.
  const order = [];
  const seen = new Set();
  const add = (scene, camera) => {
    if (seen.has(`${scene}-${camera}`)) return;
    seen.add(`${scene}-${camera}`);
    order.push({ scene, camera });
  };
  for (const [scene, about] of Object.entries(scenes)) for (const camera of Object.keys(about.cameras ?? {})) add(scene, camera);
  for (const f of [...files, ...beforeFiles].sort()) {
    const [scene, camera] = f.split("-");
    add(scene, camera);
  }
  const backends = BACKENDS.filter((b) => [...files, ...beforeFiles].some((f) => f.endsWith(`-${b}.png`)));
  const rows = order.map(({ scene, camera }) => {
    const about = scenes[scene];
    const cells = backends.flatMap((backend) =>
      PRESETS.map((preset) => {
        const file = `${scene}-${camera}-${preset}-${backend}.png`;
        const now = files.has(file) ? `<a href="${file}"><img src="${file}" alt="${escape(file)}" loading="lazy"></a>` : `<div class="missing">not drawn</div>`;
        const old = before ? (beforeFiles.has(file) ? `<a href="before/${file}"><img src="before/${file}" alt="${escape(file)}, before" loading="lazy"></a>` : `<div class="missing">not drawn before</div>`) : "";
        const pair = before ? `<div class="pair"><figure><figcaption>before</figcaption>${old}</figure><figure><figcaption>after</figcaption>${now}</figure></div>` : now;
        return `<td><div class="label">${preset} · ${backend === "webgpu" ? "WebGPU" : "WebGL 2"}</div>${pair}${figuresLine(byFile.get(file), wasByFile.get(file))}</td>`;
      }),
    );
    return `<section><h2>${escape(scene)} · ${escape(camera)}</h2><p class="about">${escape(about?.about ?? "")}${about?.cameras?.[camera] ? ` — ${escape(about.cameras[camera])}` : ""}</p><table><tr>${cells.join("")}</tr></table></section>`;
  });
  // What each preset turns on, on each backend, from the debug panel's list.
  const featureRows = backends.flatMap((backend) =>
    PRESETS.map((preset) => {
      const any = after.pictures.find((p) => p.preset === preset && p.backend === backend);
      if (!any) return "";
      const on = Object.entries(any.features ?? {}).filter(([, s]) => s === "on").map(([f]) => f);
      const off = Object.entries(any.features ?? {}).filter(([, s]) => s !== "on").map(([f, s]) => `${f} (${s === "offOnWebGL2" ? "needs WebGPU" : "preset"})`);
      return `<tr><th>${preset} · ${backend === "webgpu" ? "WebGPU" : "WebGL 2"}</th><td>${escape(on.join(", "))}</td><td>${escape(off.join(", ") || "none")}</td></tr>`;
    }),
  );
  // The pictures are of the working tree, which may hold changes not yet committed.
  const head = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
  const edited = spawnSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: root, encoding: "utf8" }).stdout.trim() !== "";
  const commit = `${edited ? `${head} with changes` : head}${look ? ` with look=${look}` : ""}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Look lab${before ? `: ${escape(before)} and ${escape(commit)}` : `: ${escape(commit)}`}</title>
<style>
  :root { color-scheme: light dark; --ink: #1d2329; --soft: #5b6670; --line: #d9dee3; --paper: #f7f8f9; --up: #b3261e; --down: #1b6e3a; }
  @media (prefers-color-scheme: dark) { :root { --ink: #e6e9ec; --soft: #9aa5af; --line: #333b42; --paper: #15191d; --up: #f2827a; --down: #6fd08f; } }
  body { margin: 0; padding: 24px 32px 48px; font: 14px/1.45 system-ui, sans-serif; color: var(--ink); background: var(--paper); }
  h1 { font-size: 22px; margin: 0 0 4px; }
  h2 { font-size: 16px; margin: 32px 0 2px; }
  p { margin: 0 0 8px; color: var(--soft); }
  table { border-collapse: collapse; }
  section table td { vertical-align: top; padding: 0 12px 0 0; }
  .label { font-weight: 600; margin: 6px 0 4px; }
  img { display: block; width: 300px; height: auto; border: 1px solid var(--line); }
  .pair { display: flex; gap: 4px; }
  .pair img { width: 220px; }
  figure { margin: 0; }
  figcaption { font-size: 12px; color: var(--soft); }
  .figures { display: flex; flex-wrap: wrap; gap: 2px 10px; max-width: 300px; margin-top: 4px; font-size: 12px; color: var(--soft); font-variant-numeric: tabular-nums; }
  .up { color: var(--up); }
  .down { color: var(--down); }
  .missing { width: 300px; height: 187px; display: grid; place-items: center; border: 1px dashed var(--line); color: var(--soft); }
  .features th, .features td { text-align: left; padding: 4px 16px 4px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
  .wide { overflow-x: auto; }
</style>
</head>
<body>
<h1>Look lab</h1>
<p>${before ? `Each picture at <code>${escape(before)}</code> (before) beside the same at <code>${escape(commit)}</code> (after).` : `Today's look at <code>${escape(commit)}</code>.`} Every camera at Low, Balanced and High, on ${backends.map((b) => (b === "webgpu" ? "WebGPU" : "WebGL 2")).join(" and ")}, drawn in software as CI draws them, with the sim paused and the motion clock frozen. Under each picture, what CI counts after a frame: render passes, full-screen passes, render target memory, draw calls, triangles and the cars in view.</p>
<h2>Features at each preset</h2>
<table class="features"><tr><th></th><th>On</th><th>Off, and why</th></tr>${featureRows.join("")}</table>
<div class="wide">${rows.join("\n")}</div>
</body>
</html>
`;
}

const options = parse(process.argv.slice(2));
let beforeDir = null;
let status = 0;
if (!options.sheetOnly && (await portBusy(5173))) {
  console.error("look: something already serves localhost:5173, and the lab would draw from it whatever checkout it serves. Stop `pnpm dev` and run again.");
  process.exit(1);
}
if (!options.sheetOnly) {
  if (options.before) beforeDir = runBefore(options.before, options.backend);
  status = runLab(root, OUT, options.backend, options.look);
  if (status !== 0) console.warn(`look: the lab failed (exit ${status}); the sheet uses the pictures it took`);
}
mkdirSync(OUT, { recursive: true });
if (beforeDir) {
  rmSync(join(OUT, "before"), { recursive: true, force: true });
  cpSync(beforeDir, join(OUT, "before"), { recursive: true });
  rmSync(beforeDir, { recursive: true, force: true });
}
const before = options.before ?? (existsSync(join(OUT, "before")) && options.sheetOnly ? "before" : null);
writeFileSync(join(OUT, "index.html"), sheet(before, options.look));
console.log(`look: the contact sheet is ${join(OUT, "index.html")}`);
process.exit(status);
