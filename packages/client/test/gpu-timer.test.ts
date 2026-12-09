import { describe, expect, it } from "vitest";
import type { WebGPURenderer } from "three/webgpu";
import { GpuTimeAverage, createGpuTimer, frameTimes, gpuTimeText, uidFrame } from "../src/render/gpu-timer";

describe("uidFrame", () => {
  it("reads the frame at the end of a render uid", () => {
    expect(uidFrame("r:3:12:f40")).toBe(40);
    expect(uidFrame("c:1:7,8:f2")).toBe(2);
  });

  it("is null for a uid of another shape", () => {
    expect(uidFrame("r:3:12")).toBeNull();
    expect(uidFrame("r:3:12:fx")).toBeNull();
  });
});

describe("frameTimes", () => {
  it("sums each frame's passes, and its full-screen passes as the pipeline's", () => {
    const timestamps = new Map([
      ["r:1:5:f10", 2], // scene pass
      ["r:2:6:f10", 0.5], // shadow map
      ["r:3:7:f10", 1], // ambient occlusion
      ["r:4:8:f10", 0.25], // output
      ["r:1:5:f11", 3],
      ["r:4:8:f11", 0.5],
    ]);
    const fullScreen = new Set(["r:3:7:f10", "r:4:8:f10", "r:4:8:f11"]);
    expect(frameTimes(timestamps, fullScreen)).toEqual([
      { frame: 10, totalMs: 3.75, pipelineMs: 1.25 },
      { frame: 11, totalMs: 3.5, pipelineMs: 0.5 },
    ]);
  });

  it("gives no pipeline time to a frame whose timed call held other calls (WebGL 2)", () => {
    // The output quad began, then the scene pass and the ambient occlusion inside it: only the quad was timed.
    const timestamps = new Map([
      ["r:3:9:f20", 7],
      ["r:1:5:f21", 2],
      ["r:2:9:f21", 0.5],
    ]);
    const fullScreen = new Set(["r:3:9:f20", "r:2:9:f21"]);
    expect(frameTimes(timestamps, fullScreen, new Set(["r:3:9:f20"]))).toEqual([
      { frame: 20, totalMs: 7, pipelineMs: null },
      { frame: 21, totalMs: 2.5, pipelineMs: 0.5 },
    ]);
  });

  it("leaves out times that are not a duration, and uids without a frame", () => {
    const timestamps = new Map([
      ["r:1:5:f1", 1],
      ["r:2:5:f1", Number.NaN],
      ["r:3:5:f1", -1],
      ["nonsense", 4],
    ]);
    expect(frameTimes(timestamps, new Set())).toEqual([{ frame: 1, totalMs: 1, pipelineMs: 0 }]);
  });
});

describe("GpuTimeAverage", () => {
  it("is null before a frame is timed", () => {
    expect(new GpuTimeAverage(3000).read(0)).toBeNull();
  });

  it("averages the frames in the window", () => {
    const average = new GpuTimeAverage(3000);
    average.add(0, { totalMs: 2, pipelineMs: 1 });
    average.add(1000, { totalMs: 4, pipelineMs: 1 });
    average.add(2000, { totalMs: 6, pipelineMs: 4 });
    expect(average.read(2000)).toEqual({ frameMs: 4, pipelineMs: 2, frames: 3 });
  });

  it("drops frames older than the window as time passes", () => {
    const average = new GpuTimeAverage(3000);
    average.add(0, { totalMs: 10, pipelineMs: 5 });
    average.add(2500, { totalMs: 2, pipelineMs: 1 });
    // Exactly the window old still counts; a moment later it goes.
    expect(average.read(3000)).toEqual({ frameMs: 6, pipelineMs: 3, frames: 2 });
    expect(average.read(3001)).toEqual({ frameMs: 2, pipelineMs: 1, frames: 1 });
  });

  it("keeps the newest frame however old, so a frame slower than the window still reads", () => {
    const average = new GpuTimeAverage(3000);
    average.add(0, { totalMs: 900, pipelineMs: 100 });
    expect(average.read(60_000)).toEqual({ frameMs: 900, pipelineMs: 100, frames: 1 });
    average.add(61_000, { totalMs: 1100, pipelineMs: 300 });
    expect(average.read(61_000)).toEqual({ frameMs: 1100, pipelineMs: 300, frames: 1 });
  });

  it("averages the pipeline over the frames that had one", () => {
    const average = new GpuTimeAverage(3000);
    average.add(0, { totalMs: 4, pipelineMs: null });
    average.add(10, { totalMs: 2, pipelineMs: 1 });
    expect(average.read(10)).toEqual({ frameMs: 3, pipelineMs: 1, frames: 2 });
    const webgl = new GpuTimeAverage(3000);
    webgl.add(0, { totalMs: 4, pipelineMs: null });
    expect(webgl.read(0)).toEqual({ frameMs: 4, pipelineMs: null, frames: 1 });
  });

  it("ignores a reading that is not a duration", () => {
    const average = new GpuTimeAverage(3000);
    average.add(0, { totalMs: Number.POSITIVE_INFINITY, pipelineMs: 0 });
    average.add(0, { totalMs: -1, pipelineMs: 0 });
    average.add(0, { totalMs: 1, pipelineMs: 2 });
    expect(average.read(0)).toEqual({ frameMs: 1, pipelineMs: 2, frames: 1 });
  });
});

describe("gpuTimeText", () => {
  it("says why the timer is off", () => {
    expect(gpuTimeText({ state: "off", reason: "this browser has no EXT_disjoint_timer_query_webgl2" })).toBe("not measured: this browser has no EXT_disjoint_timer_query_webgl2");
  });

  it("waits for the first timed frame", () => {
    expect(gpuTimeText({ state: "timing", frameMs: null, pipelineMs: null, frames: 0, windowMs: 3000 })).toBe("waiting for the first timed frame");
  });

  it("says when WebGL 2 cannot split the frame", () => {
    expect(gpuTimeText({ state: "timing", frameMs: 4, pipelineMs: null, frames: 1, windowMs: 3000 })).toBe(
      "4.00 ms a frame; WebGL 2's timer cannot tell the full-screen passes apart (mean of 1 frame over 3 s)",
    );
  });

  it("gives the frame and the pipeline's share", () => {
    expect(gpuTimeText({ state: "timing", frameMs: 2.345, pipelineMs: 0.5, frames: 180, windowMs: 3000 })).toBe("2.35 ms a frame, 0.50 ms of it full-screen passes (mean of 180 frames over 3 s)");
  });
});

/** A WebGL 2 renderer as the timer sees it: it draws a Low frame (a scene pass, then the output quad after it) and times both. */
function fakeWebGL(times: () => { scene: number; output: number; lastValue?: number }) {
  const timestamps = new Map<string, number>();
  const pool = { trackTimestamp: true, timestamps, lastValue: 0 };
  const backend = {
    trackTimestamp: true,
    disjoint: {},
    timestampQueryPool: { render: pool },
    finishRender: (() => undefined) as (context: unknown) => void,
    getTimestampUID: (context: unknown) => context as string,
  };
  let frame = 0;
  const renderer = {
    backend,
    inspector: null as unknown as { beginRender(uid: string, scene: object): void; finishRender(uid: string): void },
    resolveTimestampsAsync: async () => {
      const t = times();
      timestamps.clear();
      timestamps.set(`r:1:1:f${frame}`, t.scene);
      timestamps.set(`r:2:2:f${frame}`, t.output);
      pool.lastValue = t.lastValue ?? t.scene + t.output;
    },
  };
  const timer = createGpuTimer(renderer as unknown as WebGPURenderer, () => 0);
  /** Draws one frame the way three.js 0.187 orders the calls, then reads it. */
  async function draw(): Promise<void> {
    frame++;
    const scene = `r:1:1:f${frame}`;
    const output = `r:2:2:f${frame}`;
    renderer.inspector.beginRender(scene, {});
    renderer.backend.finishRender(scene); // the scene's query ends here
    renderer.inspector.beginRender(output, { isQuadMesh: true });
    renderer.backend.finishRender(output);
    renderer.inspector.finishRender(output);
    renderer.inspector.finishRender(scene); // the inspector hears of the scene call last
    timer.afterFrame();
    await new Promise((r) => setTimeout(r, 0));
  }
  return { timer, draw, pool };
}

describe("createGpuTimer on WebGL 2", () => {
  it("splits a Low frame: the output quad begins after the scene's query has ended", async () => {
    const { timer, draw } = fakeWebGL(() => ({ scene: 4, output: 1 }));
    await draw();
    expect(timer.report()).toMatchObject({ state: "timing", frameMs: 5, pipelineMs: 1, frames: 1 });
  });

  it("drops a batch three.js filled with the last total because the timer was disjoint", async () => {
    let disjoint = false;
    const { timer, draw, pool } = fakeWebGL(() => (disjoint ? { scene: pool.lastValue, output: pool.lastValue } : { scene: 4, output: 1 }));
    await draw();
    disjoint = true;
    await draw();
    expect(timer.report()).toMatchObject({ frameMs: 5, frames: 1 });
  });
});
