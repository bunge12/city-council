import { TRAFFIC_PERIODS, blendShareOf, simInfo, type JobReport } from "@city-council/sim";
import { useEffect, useState } from "react";
import { blocksReadout } from "../tools/block-overlay";
import { routeReadout } from "../tools/route-tool";
import { TICK_BUDGET_MS } from "./config";
import { formatSpeed } from "./format";
import { useSaveStatus, useServices, useSim } from "./hooks";
import { TickRateMeter } from "./rate";
import { CAMERA_KEYS, SHORTCUTS } from "./shortcuts";
import { VISUAL_FEATURES, featureState, type Backend, type FeatureState, type Preset, type VisualFeature } from "../render/config";
import { presetLabel } from "../render/presets";
import { PERIOD_LABELS } from "../render/traffic-colours";
import { useGraphics, usePanelOrder, useUi, useViewReadout, type GraphicsState } from "./store";

const READOUT_MS = 250;

/** The graphics preset in use and what picked it, for the debug panel. */
export function graphicsReadout(g: GraphicsState): string {
  const shown = g.shown === null ? "starting" : presetLabel(g.shown);
  const switching = g.shown !== null && g.shown !== g.wanted ? `, switching to ${presetLabel(g.wanted)}` : "";
  const b = g.benchmark;
  const measured = b.ms === null ? "" : `: ${b.ms.toFixed(1)} ms per draw${b.backend ? ` on ${b.backend}` : ""}`;
  let why: string;
  if (b.state === "running") why = "benchmark running";
  else if (g.source === "address") why = "forced by ?preset= in the address, benchmark skipped";
  else if (g.source === "player") why = `chosen in settings${b.ms === null ? "" : `; the benchmark measured ${b.ms.toFixed(1)} ms per draw on its first run`}`;
  else why = b.thisVisit ? `picked by the benchmark on this visit${measured}` : `picked by the benchmark on an earlier visit${measured}`;
  return `${shown}${switching} (${why})`;
}

/** One line of the debug panel's feature list (M5.5-01): a feature, whether it is on, and if not, why. */
export interface FeatureLine {
  feature: VisualFeature;
  state: FeatureState;
  text: string;
}

/** Every visual feature as `preset` on `backend` draws it: on, off at this preset, or off on WebGL 2. */
export function featureList(preset: Preset, backend: Backend): FeatureLine[] {
  return (Object.keys(VISUAL_FEATURES) as VisualFeature[]).map((feature) => {
    const state = featureState(VISUAL_FEATURES[feature], preset, backend);
    const why = state === "on" ? "on" : state === "offAtPreset" ? `off at ${presetLabel(preset)}` : "off on WebGL 2, needs WebGPU";
    return { feature, state, text: `${feature}: ${why}` };
  });
}

/** The feature list for the preset on screen, once the view is up. */
function FeatureList() {
  const preset = useGraphics((g) => g.shown ?? g.wanted);
  const backend = useGraphics((g) => g.backend);
  if (backend === null) return <span>-</span>;
  return (
    <ul className="feature-list">
      {featureList(preset, backend).map((line) => (
        <li key={line.feature} data-feature={line.feature} data-state={line.state}>
          {line.text}
        </li>
      ))}
    </ul>
  );
}

/** Ticks per second as the page sees them, refreshed a few times a second. */
function useTickRate(): number | null {
  const { mirror } = useServices();
  const [rate, setRate] = useState<number | null>(null);
  useEffect(() => {
    const meter = new TickRateMeter();
    const unsubscribe = mirror.subscribe(() => {
      if (mirror.state) meter.add(performance.now(), mirror.state.tick);
    });
    const timer = setInterval(() => setRate(meter.rate()), READOUT_MS);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, [mirror]);
  return rate;
}

interface MemoryInfo {
  usedJSHeapSize: number;
  jsHeapSizeLimit: number;
}

/** JS heap use where the browser reports it (Chromium), or null. */
function useMemory(): MemoryInfo | null {
  const read = () => (performance as Performance & { memory?: MemoryInfo }).memory ?? null;
  const [memory, setMemory] = useState(read);
  useEffect(() => {
    const timer = setInterval(() => {
      const m = read();
      setMemory(m && { usedJSHeapSize: m.usedJSHeapSize, jsHeapSizeLimit: m.jsHeapSizeLimit });
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  return memory;
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(0)} MB`;

/** Per-system time of the host's last step against the tick budget. */
function TickTimes() {
  const { mirror } = useServices();
  // Re-render with each delta; the timings arrive with it.
  useSim((s) => s?.tick);
  const [, refresh] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => refresh((n) => n + 1), READOUT_MS);
    return () => clearInterval(timer);
  }, []);
  const timings = mirror.stats.timings;
  const total = timings.reduce((sum, t) => sum + t.ms, 0);
  const share = total / TICK_BUDGET_MS;
  return (
    <div id="sim-timings" className="timings">
      {timings.length === 0 ? (
        "-"
      ) : (
        <>
          <ul>
            {timings.map((t) => (
              <li key={t.system}>
                {t.system} {t.ms.toFixed(3)} ms
              </li>
            ))}
          </ul>
          <div className="budget">
            <div
              className={share > 1 ? "bar over" : "bar"}
              role="meter"
              aria-label="Tick time against the budget"
              aria-valuemin={0}
              aria-valuemax={TICK_BUDGET_MS}
              aria-valuenow={Number(total.toFixed(3))}
              style={{ width: `${Math.min(share, 1) * 100}%` }}
            />
          </div>
          <span id="sim-budget">
            {total.toFixed(3)} of {TICK_BUDGET_MS} ms ({(share * 100).toFixed(1)}%)
          </span>
        </>
      )}
    </div>
  );
}

/** Elements the debug panel's test job sums: tens of milliseconds of worker time on a laptop. */
export const TEST_JOB_ELEMENTS = 20_000_000;

const JOB_WORKER_TEXT = { running: "running", starting: "starting", none: "could not start: jobs run inline", failed: "failed: the city stops on the next land tick" } as const;

/**
 * One background job as the debug panel lists it. Its land tick is the
 * first it lands on, which the step waits for its output on: an assignment
 * lands in parts from there, one a tick (#592).
 */
export function jobLine(job: JobReport): string {
  const work = job.workMs === null ? (job.where === "inline" ? "runs inline on its land tick" : "running in the worker") : `${job.where === "inline" ? "inline" : "worker"} ${job.workMs.toFixed(1)} ms`;
  const wait = job.waiting ? ", the step is waiting for it" : job.waitMs > 0 ? `, the step waited ${job.waitMs.toFixed(1)} ms` : "";
  return `#${job.id} ${job.kind}: started on tick ${job.start}, lands from tick ${job.land}, ${work}${wait}${job.landed ? ", landed" : ""}`;
}

/**
 * The background jobs (M5-11): whether the job worker runs, each job in
 * flight with its start and land ticks, how long its work took and any
 * wait on its land tick, the last few to land, and a button that starts the
 * test job.
 */
function BackgroundJobs() {
  const { mirror, sendCommand } = useServices();
  // The reports arrive with the deltas.
  useSim((s) => s?.tick);
  const test = useSim((s) => (s ? `${s.jobs.sumResult} on tick ${s.jobs.sumLanded}` : null));
  const asked = useSim((s) => (s ? s.jobs.sumAsked > 0 || s.jobs.flight.some((job) => job.kind === "sum") : false));
  const saveWait = useSaveStatus()?.lastSave?.jobWaitMs;
  const { jobs, jobWorker } = mirror.stats;
  return (
    <div id="background-jobs" className="timings">
      <span id="job-worker" data-status={jobWorker ?? ""}>
        Job worker {jobWorker === null ? "-" : JOB_WORKER_TEXT[jobWorker]}
      </span>
      <ul id="job-list">
        {jobs.map((job) => (
          <li key={job.id} data-waiting={String(job.waiting)} data-landed={String(job.landed)}>
            {jobLine(job)}
          </li>
        ))}
      </ul>
      <div className="route-tool">
        <button
          id="test-job"
          type="button"
          disabled={asked}
          title="Starts the test job, a sum over a large array, in the job worker. It lands a set number of ticks later, and the step waits for it if the worker is late."
          onClick={() => void sendCommand("RunTestJob", { elements: TEST_JOB_ELEMENTS })}
        >
          Run test job
        </button>
        <span id="test-job-result">{test === null || test.endsWith("tick -1") ? "not run yet" : `sum ${test}`}</span>
      </div>
      {saveWait !== undefined && <span id="save-job-wait">Last save waited {saveWait.toFixed(1)} ms for jobs</span>}
    </div>
  );
}

/**
 * One period's blend as the debug panel lists it (M5.7-10): its age, the
 * passes of it blended since the blend last started again, and the share
 * of the next pass that age blends in, as the sim works it out.
 */
export function blendLine(period: number, age: number): string {
  const share = blendShareOf(age);
  return `${PERIOD_LABELS[period] ?? `Period ${period}`}: age ${age}, next pass blended at ${(share * 100).toFixed(1)}%`;
}

/** Each period's blend, and the tick of the road change that last started it again. */
function TrafficBlend() {
  const ages = useSim((s) => s?.traffic.blendAge ?? null);
  const from = useSim((s) => s?.traffic.blendFrom ?? -1);
  if (ages === null) return <span>-</span>;
  return (
    <div id="traffic-blend" className="timings" data-from={String(from)}>
      <ul>
        {Array.from({ length: TRAFFIC_PERIODS }, (_, p) => (
          <li key={p} data-period={String(p)} data-age={String(ages[p] ?? 0)}>
            {blendLine(p, ages[p] ?? 0)}
          </li>
        ))}
      </ul>
      <span>{from < 0 ? "No road change recorded: none built yet, or none since an older save was opened" : `Last started again by a road change on tick ${from}`}</span>
    </div>
  );
}

/** The route tool: a button to pick two points, and the route between them or why there is none. */
function RouteTool() {
  const { routeTool } = useServices();
  const on = useUi((s) => s.tool === "route");
  const readout = useUi((s) => routeReadout(s));
  const found = useUi((s) => s.routeResult?.ok ?? null);
  return (
    <div className="route-tool">
      <button
        id="route-tool"
        type="button"
        aria-pressed={on}
        title="Click two points on the map to see the quickest road route between them. Escape clears them."
        onClick={() => routeTool.toggle()}
      >
        Pick two points
      </button>
      <span id="route-readout" data-found={found === null ? "" : String(found)}>
        {readout}
      </span>
    </div>
  );
}

/** The block overlay: a button to outline every block with its area, and how many there are. */
function BlockOverlay() {
  const { blockOverlay } = useServices();
  const on = useUi((s) => s.showBlocks);
  const readout = useUi((s) => blocksReadout(s));
  const count = useUi((s) => s.blocks?.length ?? null);
  return (
    <div className="route-tool">
      <button
        id="blocks-toggle"
        type="button"
        aria-pressed={on}
        title="Outline every area enclosed by ground-level roads, with its area."
        onClick={() => blockOverlay.toggle()}
      >
        Show blocks
      </button>
      <span id="blocks-readout" data-count={count === null ? "" : String(count)}>
        {readout}
      </span>
    </div>
  );
}

/** Numbers for whoever is building the next module. Toggled with the backquote key. */
export function DebugPanel() {
  const open = useUi((s) => s.debugOpen);
  const tick = useSim((s) => (s ? String(s.tick) : "waiting for snapshot"));
  const speed = useSim((s) => (s ? formatSpeed(s.speed) : "-"));
  const logLength = useSim((s) => (s ? String(s.logOffset + s.log.length) : "-"));
  const tps = useTickRate();
  const memory = useMemory();
  const view = useViewReadout();
  const graphics = useGraphics(graphicsReadout);
  const info = simInfo();

  const order = usePanelOrder("debug");
  return (
    <section id="debug-panel" className="panel debug-panel" aria-label="Debug panel" hidden={!open} style={{ order }}>
      <h2>Debug</h2>
      <p id="sim-info" className="hint">{`${info.name}, tick ${info.tickMs} ms`}</p>
      <dl>
        <dt>Tick</dt>
        <dd id="sim-tick">{tick}</dd>
        <dt>Speed</dt>
        <dd id="sim-speed">{speed}</dd>
        <dt>Ticks/s</dt>
        <dd id="sim-tps">{tps === null ? "-" : tps.toFixed(1)}</dd>
        <dt>Tick time</dt>
        <dd>
          <TickTimes />
        </dd>
        <dt>Background jobs</dt>
        <dd>
          <BackgroundJobs />
        </dd>
        <dt>Traffic blend</dt>
        <dd>
          <TrafficBlend />
        </dd>
        <dt>Log entries</dt>
        <dd id="sim-log-length">{logLength}</dd>
        <dt>Renderer</dt>
        <dd id="render-backend">{view.backend}</dd>
        <dt>Graphics</dt>
        <dd id="render-preset">{graphics}</dd>
        <dt>Features</dt>
        <dd id="render-features">
          <FeatureList />
        </dd>
        <dt>Frame</dt>
        <dd id="render-frame">{view.frame}</dd>
        <dt>Draw calls</dt>
        <dd id="render-draws">{view.draws}</dd>
        <dt>GPU time</dt>
        <dd id="render-gpu-time">{view.gpuTime}</dd>
        <dt>Roads</dt>
        <dd id="road-stats">{view.roads}</dd>
        <dt>Road chunk rebuilds</dt>
        <dd id="road-rebuilds">{view.roadRebuilds}</dd>
        <dt>Zoning cells</dt>
        <dd id="cell-stats">{view.cells}</dd>
        <dt>Cell chunk rebuilds</dt>
        <dd id="cell-rebuilds">{view.cellRebuilds}</dd>
        <dt>Buildings</dt>
        <dd id="building-stats">{view.buildings}</dd>
        <dt>Building updates</dt>
        <dd id="building-updates">{view.buildingUpdates}</dd>
        <dt>Building detail</dt>
        <dd id="building-forms">{view.buildingForms}</dd>
        <dt>Memory</dt>
        <dd id="memory">
          {memory ? `${mb(memory.usedJSHeapSize)} of ${mb(memory.jsHeapSizeLimit)} heap` : "not reported by this browser"}
        </dd>
        <dt>Camera</dt>
        <dd id="cam-position">{view.camPosition}</dd>
        <dt>Height</dt>
        <dd id="cam-height">{view.camHeight}</dd>
        <dt>Zoom band</dt>
        <dd id="cam-band">{view.zoomBand}</dd>
        <dt>Cursor</dt>
        <dd id="cursor-world">{view.cursor}</dd>
        <dt>Trips by mode</dt>
        <dd id="zone-modes">{view.zoneModes}</dd>
        <dt>Clicked</dt>
        <dd id="pick-world">{view.pick}</dd>
        <dt>Route</dt>
        <dd>
          <RouteTool />
        </dd>
        <dt>Blocks</dt>
        <dd>
          <BlockOverlay />
        </dd>
      </dl>
      <h3>Keys</h3>
      <dl id="shortcut-list" className="keys">
        {SHORTCUTS.map((s) => (
          <div key={s.label}>
            <dt>
              <kbd>{s.label}</kbd>
            </dt>
            <dd>{s.description}</dd>
          </div>
        ))}
        {CAMERA_KEYS.map((k) => (
          <div key={k.label}>
            <dt>
              <kbd>{k.label}</kbd>
            </dt>
            <dd>{k.description}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
