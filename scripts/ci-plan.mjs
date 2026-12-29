// Which jobs and e2e runners a CI run needs (issue #558). ci.yml's
// `changes` job and deploy.yml's `build` job call it, and
// scripts/check-e2e-timeouts.mjs reads the same runners, so the time limits
// it checks are the ones CI uses.
//
//   node scripts/ci-plan.mjs ci --event pull_request --changed changed.txt
//   node scripts/ci-plan.mjs ci --event push --changed changed.txt
//   node scripts/ci-plan.mjs deploy
//   node scripts/ci-plan.mjs nightly
//   node scripts/ci-plan.mjs --list pull_request|push|deploy|nightly
//   node scripts/ci-plan.mjs --check
//
// `ci` prints the `changes` job's outputs, a `name=value` line each:
//
// - code: false when every changed file is Markdown. Nothing else runs then,
//   on a pull request or on main.
// - measure: whether the soak and bench run. On main they always do. On a
//   pull request only when it changes something they run or measure
//   (`MEASURED` below), or the toolchain every job uses.
// - runners: the e2e job's matrix, as JSON. A pull request and a push to
//   main run the same runners: the newest milestone's walkthrough on both
//   backends, and the older ones on WebGL 2 only, on two runners.
//   The older ones on WebGPU run in nightly.yml (issue #749).
//
// With no --changed file, as for a push with no commit before it, every
// file counts as changed. `deploy` prints deploy.yml's walkthrough runners,
// and `nightly` nightly.yml's.
// `--list` prints a context's runners and the command each runs. `--check`,
// in `pnpm lint`, proves the soak and bench filter covers every file they
// import and that the plan decides as below.

import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configTimeoutMs, longestTestMs } from "./e2e-limits.mjs";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const read = (path) => readFileSync(join(rootDir, path), "utf8");

// The newest milestone: the one being built. A pull request runs its
// walkthrough on both backends, and deploy.yml walks it against the public
// address. When a new milestone starts, add its walkthrough to WALKTHROUGHS
// and its runners to MAIN_WALKTHROUGH_RUNNERS, and change this number. A
// milestone between two others has a fractional number, as M5.5 has: ids
// and file names write its dot as a dash (`milestoneId`).
export const NEWEST_MILESTONE = 5.7;

/** A milestone as runner ids write it: `5` for M5, `5-5` for M5.5. */
export const milestoneId = (milestone) => String(milestone).replace(".", "-");

// Each milestone's walkthrough: its spec file (for M0, the WebGL 2 one), the title of each backend's
// test as Playwright lists it, and the minutes its WebGL 2 test takes on a
// slow CI runner, which deals the older milestones out to the pull request
// runners that pack them together. M0 and M1 are what both of their variants took
// together on CI (up to 2.3 and 7 minutes), more than WebGL 2 alone takes.
// M2, M3, M4 and M5 took 3, 2.6, 7 and 3.5 minutes on WebGL 2 on a 4-core container,
// doubled for the slowest runners (CONTRIBUTING.md, "Runners are not the
// same speed"). scripts/check-e2e-timeouts.mjs fails when a title is not one
// Playwright lists.
export const WALKTHROUGHS = [
  { milestone: 0, spec: "webgl-walkthrough.spec.ts", webgpu: "M0 walkthrough (webgpu)", webgl: "M0 walkthrough (webgl)", webglMinutes: 2.3 },
  { milestone: 1, spec: "m1-walkthrough.spec.ts", webgpu: "M1 walkthrough (webgpu)", webgl: "M1 walkthrough (webgl)", webglMinutes: 7 },
  { milestone: 2, spec: "m2-walkthrough.spec.ts", webgpu: "M2 walkthrough (webgpu)", webgl: "M2 walkthrough (webgl)", webglMinutes: 6 },
  { milestone: 3, spec: "m3-walkthrough.spec.ts", webgpu: "M3 walkthrough (webgpu)", webgl: "M3 walkthrough (webgl)", webglMinutes: 5.2 },
  // M4 on WebGPU is two tests, the new city and the towns, each with the
  // whole test limit: as one it took 26.0 of its 26 minutes on an EPYC 7763
  // and timed out in the nightly run (#774).
  { milestone: 4, spec: "m4-walkthrough.spec.ts", webgpu: ["M4 walkthrough on WebGPU, the new city", "M4 walkthrough on WebGPU, the towns"], webgl: "M4 walkthrough on WebGL", webglMinutes: 14 },
  { milestone: 5, spec: "m5-walkthrough.spec.ts", webgpu: "M5 walkthrough on WebGPU", webgl: "M5 walkthrough on WebGL", webglMinutes: 7 },
  // M5.5 on WebGPU is four tests (#671): on a 4-core container its
  // fourteen steps took 35 minutes on software WebGPU, and 7.5 on WebGL 2.
  // Steps 1 to 8 became two (#909): with the GPU watchdog off (#906) they
  // need about 28 minutes on an EPYC 7763, over the 26 of a test's limit.
  { milestone: 5.5, spec: "m5-5-walkthrough.spec.ts", webgpu: ["M5.5 walkthrough on WebGPU, the presets and the houses", "M5.5 walkthrough on WebGPU, downtown, the factories, the highway and the shore", "M5.5 walkthrough on WebGPU, life and the bands", "M5.5 walkthrough on WebGPU, a building site, the interface and the reload"], webgl: "M5.5 walkthrough on WebGL", webglMinutes: 15 },
  // M5.6 (#829): one city, four interchanges and a roundabout drafted and built, a reload and a version 50 save.
  // 2.5 minutes on WebGL 2 and 9.1 on software WebGPU on a 4-core container: the WebGL 2 figure doubled for the
  // slowest runners. WebGPU stays one test: doubled, it is inside its 26-minute limit.
  { milestone: 5.6, spec: "m5-6-walkthrough.spec.ts", webgpu: "M5.6 walkthrough on WebGPU", webgl: "M5.6 walkthrough on WebGL", webglMinutes: 5 },
  // M5.7 (#961): four towns, game days stepped on each, a preset changed, a reload and a version 52 save. 1.9
  // minutes on WebGL 2 and 7.9 on software WebGPU on a 4-core container: the WebGL 2 figure doubled for the slowest
  // runners. WebGPU stays one test: doubled, it is inside its 26-minute limit.
  { milestone: 5.7, spec: "m5-7-walkthrough.spec.ts", webgpu: "M5.7 walkthrough on WebGPU", webgl: "M5.7 walkthrough on WebGL", webglMinutes: 4 },
];

/** A runner's minutes when it names none, the e2e job's limit before #558. */
const JOB_MINUTES = 35;

// The chromium project on six runners, one worker each, like the roads
// project. With two, the heavy tests (two tabs drawing the whole map, the
// forest) starve the page in the other worker on a slow runner, and its
// locators and screenshots time out.
//
// Six shards, each planned at about eight minutes. Issue #152 went from six
// to eight because runners on the same image are not the same speed, and on
// a slow one the same files took 1.5 to 2 times as long. Issue #225 then
// moved the perf and evidence specs, about 2,250 planned seconds, to
// .github/workflows/perf.yml, which does not gate a merge. The shard script
// balances on seconds measured on CI, slow runners and fast ones alike.
const CHROMIUM = [1, 2, 3, 4, 5, 6].map((i) => ({ id: `chromium-${i}`, project: "chromium", files: `${i}/6`, args: "--workers=1", timeout: JOB_MINUTES }));

// One worker: software WebGPU takes most of a runner's CPU. Two runners, about
// seven minutes each: on three, each spent a fifth of its five minutes on
// setting up (#1015). Its three files
// are dealt out test by test, by each test's seconds. They run on every pull
// request: their fixtures are built by the sim, they read the debug panel
// and the zone tool, and they compare the page's pixels, so a change to the
// sim or to any of the client but its sounds can change them (issue #558).
const ROADS = [1, 2].map((i) => ({ id: `roads-${i}`, project: "roads", files: `${i}/2`, args: "--no-deps --workers=1", timeout: JOB_MINUTES }));

// Every walkthrough runner, each on a machine of its own: WebGPU in software
// takes most of a runner's CPU. CI runs the newest milestone's from here on
// a pull request and on main; nightly.yml runs the older milestones' WebGPU
// tests from here (`nightlyRunners`), and deploy.yml picks M0 and the
// newest (`deployRunners`). Until #749 every push to main ran them all,
// about 60 runner-minutes a merge more. A runner without `files`
// gives its Playwright run's time limit in `limit`, in minutes.
// scripts/check-e2e-timeouts.mjs holds it to every attempt of its longest
// test plus two minutes, and to three minutes under the job's limit. The
// walkthroughs took up to 2.3 (M0), 7 (M1) and 19.5 (M2) minutes on CI.
const MAIN_WALKTHROUGH_RUNNERS = [
  // M0's two variants are two spec files since #772, so each opens a browser
  // of its own, and the runner gives a plan: on the EPYC 7763 deploy that
  // failed, 3.1 minutes on software WebGPU and about one on WebGL 2.
  { id: "walkthrough-m0", milestone: 0, backends: ["webgpu", "webgl"], timeout: JOB_MINUTES, limit: 17, plan: 5 },
  { id: "walkthrough-m1", milestone: 1, backends: ["webgpu", "webgl"], timeout: JOB_MINUTES, limit: 25 },
  // About 7.5 minutes on software WebGPU and 3 on WebGL 2 on a 4-core
  // container, with waits on the grower's draws in steps 3 and 5. A slow
  // runner takes twice that and a failed test runs again, which 35 minutes
  // does not hold.
  { id: "walkthrough-m2", milestone: 2, backends: ["webgpu", "webgl"], timeout: 60, limit: 48 },
  // The M3 walkthrough waits on the sim through held steps, two game years
  // of them in step 12, and opens two more cities in steps 9 and 11. About
  // 11 minutes on software WebGPU and 2.6 on WebGL 2 on a 4-core container,
  // against M2's 7.5 and 3 there, which took up to 14.5 on CI. Its test
  // limit is 26 minutes, a third of the job's.
  { id: "walkthrough-m3", milestone: 3, backends: ["webgpu", "webgl"], timeout: 80, limit: 68 },
  // The M4 walkthrough steps the new city through five game months at 4x
  // with the clock held, and opens three more cities in contexts of their
  // own: the copy step 6 compares with, the budget town of step 13 and the
  // milestone town of steps 9 to 12, and reloads two. About 7 minutes on
  // WebGL 2 and 16.5 on software WebGPU on a 4-core container, so its two
  // variants run on runners of their own, each with M3's limits: the test
  // limit of 26 minutes is a third of 80. Its WebGPU variant is two tests
  // (#774), and nightlyRunners gives each a runner with these limits.
  { id: "walkthrough-m4-webgpu", milestone: 4, backends: ["webgpu"], timeout: 80, limit: 68 },
  { id: "walkthrough-m4-webgl", milestone: 4, backends: ["webgl"], timeout: 80, limit: 68 },
  // The M5 walkthrough opens four towns: the plan town of steps 1 to 5,
  // the walkthrough city grown in Node for steps 6 to 11 and 14 to 16, with
  // game days at 4x on the clock held and a reload, and the cars and sound
  // towns of steps 12 and 13. About 3.5 minutes on WebGL 2 and 11 on
  // software WebGPU on a 4-core container, so M4's limits hold it, the test
  // limit of 26 minutes a third of 80.
  { id: "walkthrough-m5-webgpu", milestone: 5, backends: ["webgpu"], timeout: 80, limit: 68 },
  { id: "walkthrough-m5-webgl", milestone: 5, backends: ["webgl"], timeout: 80, limit: 68 },
  // The M5.5 walkthrough (#671) opens the look lab's city and takes it
  // through the three presets, five places, the clock, the bands, a building
  // site and a reload. Its WebGPU variant is four tests, and every runner list
  // gives each a runner of its own (`splitTests`), with M4's and M5's limits.
  { id: "walkthrough-m5-5-webgpu", milestone: 5.5, backends: ["webgpu"], timeout: 80, limit: 68 },
  { id: "walkthrough-m5-5-webgl", milestone: 5.5, backends: ["webgl"], timeout: 80, limit: 68 },
  // The M5.6 walkthrough (#829) opens the walkthrough city, drafts and builds four interchanges and a roundabout
  // with the clock held, reloads, and opens a version 50 save. Each backend on a runner of its own, with M5.5's limits.
  { id: "walkthrough-m5-6-webgpu", milestone: 5.6, backends: ["webgpu"], timeout: 80, limit: 68 },
  { id: "walkthrough-m5-6-webgl", milestone: 5.6, backends: ["webgl"], timeout: 80, limit: 68 },
  // The M5.7 walkthrough (#961) opens the trade town, the traffic overlay's town, the industry town and a version 52
  // save, steps game days on each with the clock held, changes preset once and reloads. Each backend on a runner of
  // its own, with M5.6's limits.
  { id: "walkthrough-m5-7-webgpu", milestone: 5.7, backends: ["webgpu"], timeout: 80, limit: 68 },
  { id: "walkthrough-m5-7-webgl", milestone: 5.7, backends: ["webgl"], timeout: 80, limit: 68 },
];

/** A title as a regular expression that matches only it. Playwright's -g ignores case. */
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The runner as the e2e job's matrix takes it: its tests become a -g pattern. */
function walkthroughRunner({ id, milestone, backends, timeout, limit, plan }) {
  const tests = backends.flatMap((b) => {
    const w = WALKTHROUGHS.find((x) => x.milestone === milestone);
    if (!w) throw new Error(`no walkthrough for M${milestone} in WALKTHROUGHS`);
    return [w[b]].flat();
  });
  return { id, project: "walkthrough", args: "--no-deps --workers=1", timeout, limit, ...(plan ? { plan } : {}), grep: tests.map(escape).join("|"), tests };
}

/** How many runners share the older milestones' WebGL 2 walkthroughs. */
const OLDER_RUNNERS = 2;

/**
 * The pull request runners for the older milestones' WebGL 2 tests, one
 * after another with one worker. On one runner they took 32 minutes, twice
 * the next longest job, and every pull request waited for them (#1015). The
 * longest goes first, each to the runner with the least so far. A runner's
 * plan is the sum of its walkthroughs' minutes on a slow runner. Its
 * Playwright run gets that plan, every attempt of its longest test and two
 * minutes; the job gets three more, and never less than three times its
 * longest test, the rule scripts/check-e2e-timeouts.mjs holds. The limits
 * follow the spec files, so they move with NEWEST_MILESTONE.
 */
export function olderWebglRunners(newest = NEWEST_MILESTONE) {
  const shares = Array.from({ length: OLDER_RUNNERS }, () => ({ minutes: 0, walkthroughs: [] }));
  for (const w of WALKTHROUGHS.filter((x) => x.milestone < newest).sort((a, b) => b.webglMinutes - a.webglMinutes || a.milestone - b.milestone)) {
    const least = shares.reduce((a, b) => (b.minutes < a.minutes ? b : a));
    least.minutes += w.webglMinutes;
    least.walkthroughs.push(w);
  }
  const defaultMs = configTimeoutMs(read("playwright.config.ts"));
  return shares
    .filter((s) => s.walkthroughs.length > 0)
    .map(({ minutes, walkthroughs }, i) => {
      const longestMinutes = Math.max(...walkthroughs.map((w) => longestTestMs(read(`e2e/${w.spec}`), defaultMs))) / 60_000;
      if (!Number.isFinite(longestMinutes)) throw new Error("a walkthrough sets a time limit that cannot be read: run node scripts/check-e2e-timeouts.mjs");
      const plan = Math.ceil(minutes);
      const limit = Math.ceil(plan + 2 * longestMinutes + 2);
      const timeout = Math.max(limit + 3, Math.ceil(3 * longestMinutes));
      const tests = walkthroughs.map((w) => w.webgl);
      return { id: `walkthrough-older-webgl-${i + 1}`, project: "walkthrough", args: "--no-deps --workers=1", timeout, limit, plan, grep: tests.map(escape).join("|"), tests };
    });
}

/**
 * Every runner of ci.yml's e2e job on a push to main: the same as on a pull
 * request (issue #749). Each merge to main used about 520 runner-minutes
 * with every walkthrough on both backends and perf.yml beside it, and the
 * repository gets 20 jobs at a time, so pull requests waited up to 50
 * minutes behind a merge for their first job.
 */
export function mainRunners() {
  return pullRequestRunners();
}

/**
 * Every runner of ci.yml's e2e job on a pull request: the chromium and
 * roads runners, the newest milestone's walkthrough runners, and the runners
 * for the older milestones on WebGL 2. Their WebGPU tests run at night
 * (`nightlyRunners`).
 */
export function pullRequestRunners() {
  const newest = MAIN_WALKTHROUGH_RUNNERS.filter((r) => r.milestone === NEWEST_MILESTONE).flatMap((r) => splitTests(walkthroughRunner(r)));
  return [...CHROMIUM, ...ROADS, ...newest, ...olderWebglRunners()];
}

/**
 * nightly.yml's walkthroughs: the older milestones on WebGPU, which no run
 * of ci.yml takes (issue #749). A WebGPU-only break in one of them shows the
 * next morning, in the issue titled "Nightly failed", rather than on the
 * commit that made it.
 */
export function nightlyRunners() {
  // A walkthrough of more than one WebGPU test gets a runner for each (#774).
  return MAIN_WALKTHROUGH_RUNNERS.filter((r) => r.milestone < NEWEST_MILESTONE && r.backends.includes("webgpu")).flatMap((r) => {
    return splitTests(walkthroughRunner({ ...r, id: `walkthrough-m${milestoneId(r.milestone)}-webgpu`, backends: ["webgpu"] }));
  });
}

/** A runner of more than one test as a runner for each, `-1`, `-2` and so on after its id (#774), each with its limits. */
function splitTests(runner) {
  if (runner.tests.length === 1) return [runner];
  return runner.tests.map((title, i) => ({ ...runner, id: `${runner.id}-${i + 1}`, grep: escape(title), tests: [title] }));
}

/**
 * deploy.yml's walkthroughs against the public address: M0, whose cold load
 * it holds to the 5 s budget (issue #154), on both backends, and the newest
 * milestone on WebGL 2. ci.yml runs every walkthrough on both backends on
 * the same commit; this run only has to show the published site loads and
 * plays. The newest one's WebGL 2 test takes less than half of its WebGPU
 * one, and M0 already loads the published build on WebGPU. The ids lose
 * `walkthrough-`, as deploy.yml names its jobs `walkthrough (<id>)`.
 */
export function deployRunners() {
  const pick = MAIN_WALKTHROUGH_RUNNERS.filter((r) => r.milestone === 0 || (r.milestone === NEWEST_MILESTONE && r.backends.includes("webgl")));
  return pick.map((r) => {
    const backends = r.milestone === 0 ? r.backends : ["webgl"];
    return { ...walkthroughRunner({ ...r, backends }), id: r.id.replace(/^walkthrough-/, "") };
  });
}

// What the soak and bench run or measure (issue #558). On a pull request
// they run only when a changed file matches one of MEASURED and none of
// NOT_MEASURED. `--check` walks the imports of every bench and soak file and
// of the scripts that run them, and fails when one reaches a file this
// leaves out. When unsure, a path goes in: a filter too wide costs minutes,
// one too narrow lets a slower sim through to main.
const MEASURED = [
  // The sim, its balance JSON and budgets.json, its benches and their config.
  /^packages\/sim\//,
  // The worker host, the render and tool code the client's benches time,
  // the soak, and their Vite and Vitest configs.
  /^packages\/client\//,
  // What every job runs on: dependencies, TypeScript, Node, the workflows.
  /(^|\/)package\.json$/,
  /^pnpm-lock\.yaml$/,
  /^pnpm-workspace\.yaml$/,
  /^\.npmrc$/,
  /^tsconfig[\w.-]*\.json$/,
  /^\.nvmrc$/,
  /^\.node-version$/,
  /^\.github\/workflows\//,
  // The scripts that run them and judge their budgets, and this one.
  /^scripts\/budget-[\w-]+\.mjs$/,
  /^scripts\/ci-plan\.mjs$/,
];
const NOT_MEASURED = [
  // The React panels and the sounds: no bench or soak imports them.
  /^packages\/client\/src\/(ui|sound)\//,
  // The client's unit tests and their snapshots. Its benches and the
  // helpers they share (budget.ts, job-thread.ts) stay in.
  /^packages\/client\/test\/.*\.test\.tsx?$/,
  /^packages\/client\/test\/__snapshots__\//,
  /\.md$/,
];

/** Whether a change to the file can change what the soak or bench measure. */
export function measured(file) {
  return MEASURED.some((p) => p.test(file)) && !NOT_MEASURED.some((p) => p.test(file));
}

/** The `changes` job's outputs for these changed files, or null for "every file". */
export function plan(event, changed) {
  const all = changed === null;
  const code = all || changed.some((f) => !f.endsWith(".md"));
  const push = event !== "pull_request";
  const measure = code && (push || all || changed.some(measured));
  return { code, measure, runners: push ? mainRunners() : pullRequestRunners() };
}

/** The matrix entry without the fields only the checks read. */
function matrixEntry(runner) {
  const entry = { ...runner };
  delete entry.tests;
  return entry;
}

/** Files reached from these entries through relative imports, `new URL(...)` and the sim's entry. */
function importClosure(entries) {
  const seen = new Set();
  const file = (p) => [p, `${p}.ts`, `${p}.tsx`, `${p}.mjs`, `${p}/index.ts`].find((c) => existsSync(c) && statSync(c).isFile()) ?? null;
  const walk = (path) => {
    if (seen.has(path)) return;
    seen.add(path);
    if (!/\.(m?[jt]sx?)$/.test(path)) return;
    const source = readFileSync(path, "utf8");
    for (const m of source.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']|new URL\(\s*["']([^"']+)["']/g)) {
      const spec = (m[1] ?? m[2] ?? "").replace(/\?.*$/, "");
      const target = spec.startsWith(".") ? file(resolve(dirname(path), spec)) : spec === "@city-council/sim" ? file(join(rootDir, "packages/sim/src/index.ts")) : null;
      if (target) walk(target);
    }
  };
  for (const e of entries) walk(join(rootDir, e));
  return [...seen].map((f) => relative(rootDir, f).split("\\").join("/"));
}

/** What the soak and bench run: every bench and soak file, their configs, and the scripts around them. */
function measuredEntries() {
  const found = [];
  for (const pkg of readdirSync(join(rootDir, "packages"))) {
    const dir = `packages/${pkg}`;
    for (const f of readdirSync(join(rootDir, dir), { recursive: true }).map(String)) {
      if (f.split(/[\\/]/).includes("node_modules")) continue;
      if (/\.(bench|soak)\.ts$/.test(f) || /^vitest(\.\w+)?\.config\.ts$/.test(f)) found.push(`${dir}/${f.split("\\").join("/")}`);
    }
  }
  return [...found, "scripts/budget-retry.mjs", "scripts/budget-table.mjs", "scripts/budget-append.mjs"];
}

/** Problems with the plan, as messages: the filter misses a measured file, or a decision is not what it should be. */
export function checkProblems() {
  const problems = [];
  const entries = measuredEntries();
  if (!entries.some((e) => e.endsWith(".soak.ts")) || !entries.some((e) => e.endsWith(".bench.ts"))) problems.push("ci-plan: found no soak or no bench file to check the filter against");
  for (const f of importClosure(entries)) {
    if (!measured(f)) problems.push(`ci-plan: the soak or bench imports ${f}, which MEASURED and NOT_MEASURED in scripts/ci-plan.mjs leave out, so a pull request that changes it would skip them`);
  }
  const ids = (runners) => runners.map((r) => r.id).join(" ");
  const cases = [
    ["Markdown only", "pull_request", ["docs/PRD.md", "CLAUDE.md"], { code: false, measure: false }],
    ["a panel", "pull_request", ["packages/client/src/ui/TopBar.tsx", "e2e/ui-shell.spec.ts"], { code: true, measure: false }],
    ["the renderer", "pull_request", ["packages/client/src/render/roads.ts"], { code: true, measure: true }],
    ["the sim", "pull_request", ["packages/sim/src/grower.ts"], { code: true, measure: true }],
    ["a balance figure", "pull_request", ["packages/sim/balance/economy.json"], { code: true, measure: true }],
    ["a workflow", "pull_request", [".github/workflows/ci.yml"], { code: true, measure: true }],
    ["the lockfile", "pull_request", ["pnpm-lock.yaml"], { code: true, measure: true }],
    ["a push to main", "push", ["packages/client/src/ui/TopBar.tsx"], { code: true, measure: true }],
    ["a Markdown push to main", "push", ["README.md"], { code: false, measure: false }],
    ["a push with no commit before", "push", null, { code: true, measure: true }],
  ];
  for (const [name, event, changed, want] of cases) {
    const got = plan(event, changed);
    if (got.code !== want.code || got.measure !== want.measure) problems.push(`ci-plan self-test: ${name} gave code=${got.code} measure=${got.measure}, not code=${want.code} measure=${want.measure}`);
  }
  const main = ids(mainRunners());
  const pr = ids(pullRequestRunners());
  const older = olderWebglRunners();
  if (pr !== main || older.length === 0 || older.some((r) => !pr.includes(r.id))) problems.push("ci-plan self-test: a pull request and main should run the same runners, the older milestones on WebGL 2 among them");
  // A walkthrough of more than one test on a backend (#774) is held to the
  // limits of one test a runner, which only nightlyRunners deals out: no
  // other runner may run two of its tests one after the other.
  for (const w of WALKTHROUGHS) {
    for (const titles of [w.webgpu, w.webgl].filter(Array.isArray)) {
      for (const r of [...mainRunners(), ...nightlyRunners(), ...deployRunners()]) {
        if (titles.filter((t) => r.tests?.includes(t)).length > 1) problems.push(`ci-plan self-test: runner ${r.id} runs ${titles.length} M${w.milestone} tests one after the other; give each a runner of its own, as nightlyRunners does`);
      }
    }
  }
  // Every walkthrough test runs on main or at night, and only one of them.
  const nightly = nightlyRunners();
  for (const w of WALKTHROUGHS) {
    for (const title of [w.webgpu, w.webgl].flat()) {
      const where = [...mainRunners(), ...nightly].filter((r) => r.tests?.includes(title)).length;
      if (where !== 1) problems.push(`ci-plan self-test: "${title}" runs on ${where} runners of main and the nightly run, not one`);
    }
  }
  if (older.some((r) => r.tests.some((t) => !WALKTHROUGHS.some((w) => w.webgl === t && w.milestone < NEWEST_MILESTONE)))) problems.push("ci-plan self-test: the older milestones' runners run more than their WebGL 2 tests");
  // Each title is picked by the pattern of the one runner that lists it, and by no other's.
  const titles = WALKTHROUGHS.flatMap((w) => [w.webgpu, w.webgl].flat());
  for (const r of older) {
    const picked = titles.filter((t) => new RegExp(r.grep, "i").test(t));
    if (picked.length !== r.tests.length || picked.some((t) => !r.tests.includes(t))) problems.push(`ci-plan self-test: the -g pattern of ${r.id} picks ${picked.join(", ")}, not ${r.tests.join(", ")}`);
  }
  // A fractional milestone (M5.5) writes its dot as a dash in every id, which names jobs and artifacts.
  for (const r of [...mainRunners(), ...nightlyRunners(), ...deployRunners()]) {
    if (!/^[a-z0-9-]+$/.test(r.id)) problems.push(`ci-plan self-test: runner id ${r.id} has more than letters, digits and dashes`);
  }
  const deploy = deployRunners();
  if (deploy.length !== 2 || deploy[0]?.tests.length !== 2 || deploy[1]?.tests.join() !== WALKTHROUGHS.find((w) => w.milestone === NEWEST_MILESTONE)?.webgl) problems.push(`ci-plan self-test: deploy should walk M0 on both backends and M${NEWEST_MILESTONE} on WebGL 2, not ${ids(deploy)}`);
  return problems;
}

function main() {
  const args = process.argv.slice(2);
  const option = (name) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  if (args[0] === "--check") {
    const problems = checkProblems();
    if (problems.length > 0) {
      console.error(problems.join("\n"));
      process.exit(1);
    }
    console.log(`ci-plan: the soak and bench filter covers every file they import, and the plan decides as it should.`);
    return;
  }
  if (args[0] === "--list") {
    const context = args[1] ?? "pull_request";
    const runners = context === "deploy" ? deployRunners() : context === "nightly" ? nightlyRunners() : context === "push" ? mainRunners() : pullRequestRunners();
    for (const r of runners) {
      // The command to run its share on this machine, as CONTRIBUTING.md gives it.
      const command = r.files
        ? `pnpm e2e:shard ${r.files}${r.project === "chromium" ? "" : ` --project ${r.project}`}`
        : `xvfb-run -a pnpm e2e --project ${r.project} ${r.args} -g '${r.grep}'`;
      console.log(`${r.id}: ${r.timeout} min job${r.limit ? `, Playwright stops at ${r.limit}` : ""}${r.plan ? `, planned ${r.plan}` : ""}\n    ${command}`);
    }
    return;
  }
  if (args[0] === "deploy") {
    console.log(`walkthroughs=${JSON.stringify(deployRunners().map(matrixEntry))}`);
    return;
  }
  if (args[0] === "nightly") {
    console.log(`walkthroughs=${JSON.stringify(nightlyRunners().map(matrixEntry))}`);
    return;
  }
  if (args[0] === "ci") {
    const event = option("--event");
    const changedFile = option("--changed");
    if (!event) {
      console.error("usage: node scripts/ci-plan.mjs ci --event <pull_request|push> [--changed <file of changed paths>]");
      process.exit(1);
    }
    const changed = changedFile ? readFileSync(changedFile, "utf8").split("\n").filter(Boolean) : null;
    const decided = plan(event, changed);
    // The reasons, for the job's log; the outputs go to stdout.
    console.error(changed === null ? "No list of changed files: every job runs." : `${changed.length} changed files.`);
    console.error(decided.code ? "Code changed: the tests run." : "Only Markdown files changed: the tests are skipped.");
    if (decided.code && event === "pull_request") {
      const hits = (changed ?? []).filter(measured);
      console.error(hits.length > 0 ? `The soak and bench run, for: ${hits.slice(0, 10).join(", ")}${hits.length > 10 ? ", ..." : ""}` : "Nothing the soak or bench measures changed: they are skipped.");
    }
    console.error(`e2e runners: ${decided.runners.map((r) => r.id).join(", ")}`);
    console.log(`code=${decided.code}`);
    console.log(`measure=${decided.measure}`);
    console.log(`runners=${JSON.stringify(decided.runners.map(matrixEntry))}`);
    return;
  }
  console.error("usage: node scripts/ci-plan.mjs ci --event <event> [--changed <file>] | deploy | nightly | --list <pull_request|push|deploy|nightly> | --check");
  process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
