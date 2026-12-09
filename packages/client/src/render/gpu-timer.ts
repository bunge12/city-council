// The GPU timer (M5.5-04, #657): how long the GPU spends on a frame, and on
// the full-screen passes of the render pipeline within it, averaged over a
// few seconds for the debug panel and the test hook.
//
// three.js 0.187 times each render call when the renderer is made with
// `trackTimestamp`: WebGPU timestamp queries where the adapter offers
// `timestamp-query`, `EXT_disjoint_timer_query_webgl2` on WebGL 2 where the
// browser offers it, and nothing otherwise. Each call's time is kept under a
// uid that ends in the frame's number, and the same uid goes to the
// renderer's inspector with the scene the call drew. A quad mesh there is a
// full-screen pass: the pipeline's ambient occlusion, denoiser, bloom and
// output, or at Low only the output pass that converts the frame for the
// canvas. Everything else is the scene and its shadow maps.
//
// WebGPU times each render pass on its own. WebGL's timer queries cannot
// nest, and three.js skips a query that would start inside another: the
// pipeline draws its scene pass and its effects from inside the output
// quad's call, so on WebGL 2 that one time holds the whole frame. The total
// is still right there, but the full-screen share is not known, and the
// timer says so rather than report the whole frame as the pipeline's. At
// Low nothing nests: the output quad is drawn after the scene's query ends,
// so WebGL 2 splits that frame too.
//
// A software renderer's time says nothing about a GPU (CI has none), so this
// is reported and never held: frame-budgets.json says what it is read against.

import { InspectorBase, type Scene, type WebGPURenderer } from "three/webgpu";

/** How long the average runs over: a few seconds, so one slow frame does not swing it. */
export const GPU_TIME_WINDOW_MS = 3000;

/** One frame as the GPU timed it. */
export interface GpuFrameTime {
  frame: number;
  /** Every pass of the frame. */
  totalMs: number;
  /** The full-screen passes among them, or null when one timed call held other passes too (WebGL 2). */
  pipelineMs: number | null;
}

/** What the timer reads: off where the browser offers no timer, else the averages so far. */
export type GpuTimeReport =
  | { state: "off"; reason: string }
  | {
      state: "timing";
      /** Null before a frame is timed. */
      frameMs: number | null;
      /** Null before a frame is timed, or when no frame's full-screen passes could be told apart. */
      pipelineMs: number | null;
      frames: number;
      windowMs: number;
    };

/** The frame number at the end of a three.js timestamp uid (`r:3:12:f40`), or null for a uid of another shape. */
export function uidFrame(uid: string): number | null {
  const at = uid.lastIndexOf(":f");
  if (at < 0) return null;
  const frame = Number(uid.slice(at + 2));
  return Number.isInteger(frame) ? frame : null;
}

/**
 * Sums `timestamps` (uid to milliseconds) into one time a frame, oldest first, counting a uid in `fullScreen` as
 * the pipeline's too. A frame with a time under a uid in `enclosing`, a call other calls began inside, gets no
 * pipeline time: that time held them.
 */
export function frameTimes(timestamps: ReadonlyMap<string, number>, fullScreen: ReadonlySet<string>, enclosing: ReadonlySet<string> = new Set()): GpuFrameTime[] {
  const frames = new Map<number, GpuFrameTime>();
  for (const [uid, ms] of timestamps) {
    const frame = uidFrame(uid);
    if (frame === null || !Number.isFinite(ms) || ms < 0) continue;
    let time = frames.get(frame);
    if (!time) frames.set(frame, (time = { frame, totalMs: 0, pipelineMs: 0 }));
    time.totalMs += ms;
    if (enclosing.has(uid)) time.pipelineMs = null;
    else if (fullScreen.has(uid) && time.pipelineMs !== null) time.pipelineMs += ms;
  }
  return [...frames.values()].sort((a, b) => a.frame - b.frame);
}

/**
 * The mean of the frames timed in the last `windowMs`, by the time each was read. The newest frame stays in
 * however old it is, so a frame slower than the window still reads.
 */
export class GpuTimeAverage {
  private readonly samples: { at: number; totalMs: number; pipelineMs: number | null }[] = [];

  constructor(readonly windowMs = GPU_TIME_WINDOW_MS) {}

  add(at: number, time: Pick<GpuFrameTime, "totalMs" | "pipelineMs">): void {
    const pipeline = time.pipelineMs;
    if (!Number.isFinite(time.totalMs) || time.totalMs < 0) return;
    if (pipeline !== null && (!Number.isFinite(pipeline) || pipeline < 0)) return;
    this.samples.push({ at, totalMs: time.totalMs, pipelineMs: pipeline });
    this.drop(at);
  }

  /** The averages at `now`, or null before any frame was timed. `pipelineMs` is over the frames that had one. */
  read(now: number): { frameMs: number; pipelineMs: number | null; frames: number } | null {
    this.drop(now);
    const n = this.samples.length;
    if (n === 0) return null;
    let total = 0;
    let pipeline = 0;
    let split = 0;
    for (const s of this.samples) {
      total += s.totalMs;
      if (s.pipelineMs === null) continue;
      pipeline += s.pipelineMs;
      split++;
    }
    return { frameMs: total / n, pipelineMs: split > 0 ? pipeline / split : null, frames: n };
  }

  private drop(now: number): void {
    // The newest stays, so `read` has a frame to give while frames come slower than the window.
    let old = 0;
    for (const sample of this.samples.slice(0, -1)) {
      if (now - sample.at <= this.windowMs) break;
      old++;
    }
    if (old > 0) this.samples.splice(0, old);
  }
}

/** Records, under the uid their time comes back with, which render calls drew a quad mesh and which had others begin inside them. */
class PassInspector extends InspectorBase {
  readonly fullScreen = new Set<string>();
  readonly enclosing = new Set<string>();
  private readonly open: string[] = [];

  override beginRender(uid: string, scene: Scene): void {
    // A QuadMesh stands in for the scene when a pass draws over the whole target.
    if ((scene as Scene & { isQuadMesh?: boolean }).isQuadMesh === true) this.fullScreen.add(uid);
    for (const outer of this.open) this.enclosing.add(outer);
    this.open.push(uid);
  }

  override finishRender(uid: string): void {
    const at = this.open.lastIndexOf(uid);
    if (at >= 0) this.open.splice(at, 1);
  }

  /**
   * The call's pass has ended on the GPU. three.js draws the output quad after the scene's pass ends and
   * before the inspector hears the scene call finish, and that quad is timed on its own, not inside.
   */
  passEnded(uid: string): void {
    this.finishRender(uid);
  }

  /** Forgets the uids of frames up to `frame`, and of any uid without one. */
  forget(frame: number): void {
    for (const set of [this.fullScreen, this.enclosing]) {
      for (const uid of set) {
        const f = uidFrame(uid);
        if (f === null || f <= frame) set.delete(uid);
      }
    }
  }
}

type Pool = { trackTimestamp: boolean; timestamps: Map<string, number>; lastValue?: number } | null | undefined;
type Timed = {
  trackTimestamp?: boolean;
  disjoint?: unknown;
  isWebGPUBackend?: boolean;
  timestampQueryPool?: { render?: Pool };
  finishRender?: (context: unknown) => void;
  getTimestampUID?: (context: unknown) => string;
};

/**
 * Times the frames of `renderer`, which must be made with `trackTimestamp: true`. Call `afterFrame` after each
 * frame is drawn; it reads what the GPU has finished without waiting for it.
 */
export function createGpuTimer(renderer: WebGPURenderer, now: () => number = () => performance.now()): { afterFrame(): void; report(): GpuTimeReport } {
  const backend = renderer.backend as unknown as Timed;
  const webgpu = backend.isWebGPUBackend === true;
  const offered = backend.trackTimestamp === true && (webgpu || (backend.disjoint ?? null) !== null);
  const average = new GpuTimeAverage();
  const inspector = new PassInspector();
  if (offered) renderer.inspector = inspector;
  // On WebGL, tell the inspector when a call's query ends, so a call that begins after it is not taken for one inside it.
  const finishRender = backend.finishRender;
  const uidOf = backend.getTimestampUID;
  if (offered && !webgpu && finishRender && uidOf) {
    backend.finishRender = (context) => {
      finishRender.call(backend, context);
      inspector.passEnded(uidOf.call(backend, context));
    };
  }
  // Only WebGL's queries skip the calls inside another; WebGPU times each pass apart.
  const enclosing = webgpu ? new Set<string>() : inspector.enclosing;
  let reading = false;
  let lastFrame = -1;

  async function read(): Promise<void> {
    // When WebGL's timer was disjoint (the GPU changed clocks, say), three.js gives each query the last batch's
    // whole-frame total in place of a time. Such a batch is dropped, not averaged.
    const before = webgpu ? undefined : backend.timestampQueryPool?.render?.lastValue;
    await renderer.resolveTimestampsAsync("render");
    const timestamps = backend.timestampQueryPool?.render?.timestamps;
    if (!timestamps) return;
    const disjoint = before !== undefined && [...timestamps.values()].some((ms) => ms === before);
    const at = now();
    for (const time of frameTimes(timestamps, inspector.fullScreen, enclosing)) {
      if (time.frame <= lastFrame) continue;
      if (!disjoint) average.add(at, time);
      lastFrame = time.frame;
    }
    // The uids of frames read, and of any older whose times never came back, are not asked about again.
    inspector.forget(lastFrame);
  }

  return {
    afterFrame() {
      if (!offered || reading) return;
      reading = true;
      read()
        .catch(() => undefined)
        .finally(() => {
          reading = false;
        });
    },
    report() {
      if (!offered) {
        return { state: "off", reason: webgpu ? "this adapter has no timestamp queries" : "this browser has no EXT_disjoint_timer_query_webgl2" };
      }
      const read = average.read(now());
      return { state: "timing", frameMs: read?.frameMs ?? null, pipelineMs: read?.pipelineMs ?? null, frames: read?.frames ?? 0, windowMs: average.windowMs };
    },
  };
}

/** The debug panel's line for `report`. */
export function gpuTimeText(report: GpuTimeReport): string {
  if (report.state === "off") return `not measured: ${report.reason}`;
  if (report.frameMs === null) return "waiting for the first timed frame";
  const seconds = (report.windowMs / 1000).toFixed(0);
  const over = `mean of ${report.frames} ${report.frames === 1 ? "frame" : "frames"} over ${seconds} s`;
  const frame = `${report.frameMs.toFixed(2)} ms a frame`;
  if (report.pipelineMs === null) return `${frame}; WebGL 2's timer cannot tell the full-screen passes apart (${over})`;
  return `${frame}, ${report.pipelineMs.toFixed(2)} ms of it full-screen passes (${over})`;
}
