// The clock channel that lets a test hold the worker's clock and step the
// sim by hand (issue #224), over an in-memory pair of ports.
import { describe, expect, it } from "vitest";
import { createBareState } from "@city-council/sim";
import { ClockClient, parseClockRequest, serveClock, type FromClock, type ToClock } from "../src/protocol/clock";
import { MAX_CATCH_UP_STEPS, SimHost } from "../src/protocol/host";
import { SimMirror } from "../src/protocol/mirror";
import { isSimMessage, memoryTransportPair, portTransport, type MessagePortLike, type SimTransport } from "../src/protocol/transport";
import type { FromSimMessage, ToSimMessage } from "@city-council/sim";

/** Two ends of a clock channel, delivering synchronously. */
function clockPair(): { page: SimTransport<ToClock, FromClock>; worker: SimTransport<FromClock, unknown> } {
  const toWorker = new Set<(m: unknown) => void>();
  const toPage = new Set<(m: FromClock) => void>();
  return {
    page: { send: (m) => toWorker.forEach((h) => h(structuredClone(m))), onMessage: (h) => (toPage.add(h), () => void toPage.delete(h)) },
    worker: { send: (m) => toPage.forEach((h) => h(structuredClone(m))), onMessage: (h) => (toWorker.add(h), () => void toWorker.delete(h)) },
  };
}

/**
 * Two ends of one port, like a worker's: each message is delivered on its
 * own later task, in the order sent, to every listener on the other end.
 */
function portPair(): { page: MessagePortLike; worker: MessagePortLike } {
  const end = () => new Set<(event: MessageEvent) => void>();
  const pageListeners = end();
  const workerListeners = end();
  const port = (to: Set<(event: MessageEvent) => void>, own: Set<(event: MessageEvent) => void>): MessagePortLike => ({
    postMessage: (data) => {
      const copy: unknown = structuredClone(data);
      setTimeout(() => to.forEach((l) => l({ data: copy } as MessageEvent)), 0);
    },
    addEventListener: (_type, listener) => void own.add(listener),
    removeEventListener: (_type, listener) => void own.delete(listener),
  });
  return { page: port(workerListeners, pageListeners), worker: port(pageListeners, workerListeners) };
}

describe("the clock channel", () => {
  it("over one port shared with the sim protocol, applies a command sent before an advance and has its delta in the copy when the advance resolves", async () => {
    const ports = portPair();
    const host = new SimHost(createBareState(5), portTransport(ports.worker, isSimMessage), () => 0);
    serveClock(host, portTransport(ports.worker, (d) => !isSimMessage(d) && (d as { channel?: string }).channel === "clock"));
    const mirror = new SimMirror(portTransport<ToSimMessage, FromSimMessage>(ports.page, isSimMessage), "p1");
    const clock = new ClockClient(portTransport(ports.page, (d) => !isSimMessage(d)));
    await clock.hold();
    const settled = mirror.sendCommandSettled("SetSpeed", { speed: 4 });
    const tick = await clock.advance(10);
    expect(tick).toBe(10);
    expect(mirror.state?.tick).toBe(10);
    expect(mirror.state?.speed).toBe(4);
    await expect(settled).resolves.toEqual({ ok: true });
  });


  it("holds the host, runs the steps asked for with the delta in the copy first, and releases it", async () => {
    const { client, host: hostEnd } = memoryTransportPair();
    let now = 0;
    const host = new SimHost(createBareState(3), hostEnd, () => now);
    const mirror = new SimMirror(client, "p1");
    const { page, worker } = clockPair();
    serveClock(host, worker);
    const clock = new ClockClient(page);

    await expect(clock.hold()).resolves.toBe(0);
    now += 10_000;
    host.pump();
    expect(mirror.state?.tick).toBe(0);
    await expect(clock.advance(25)).resolves.toBe(25);
    expect(mirror.state?.tick).toBe(25);
    await expect(clock.release()).resolves.toBe(25);
    for (let i = 0; i < 10; i++) {
      now += 100;
      host.pump();
    }
    expect(mirror.state?.tick).toBe(35);
  });

  it("reports the tick with the time the clock paced the sim for, less a stall's dropped time and any time held (#775)", async () => {
    const { client, host: hostEnd } = memoryTransportPair();
    let now = 0;
    const host = new SimHost(createBareState(3), hostEnd, () => now);
    new SimMirror(client, "p1");
    const { page, worker } = clockPair();
    serveClock(host, worker);
    const clock = new ClockClient(page);
    await expect(clock.pace()).resolves.toEqual({ tick: 0, pacedMs: 0 });

    // A second of pumps every 10 ms: ten steps over 1000 ms paced.
    for (let i = 0; i < 100; i++) {
      now += 10;
      host.pump();
    }
    await expect(clock.pace()).resolves.toEqual({ tick: 10, pacedMs: 1000 });

    // A five-second stall catches up eight steps; the rest of it never counts.
    now += 5_000;
    host.pump();
    const stalled = await clock.pace();
    expect(stalled.tick).toBe(10 + MAX_CATCH_UP_STEPS);
    expect(stalled.pacedMs).toBe(1000 + MAX_CATCH_UP_STEPS * 100);

    // Held time is not paced, and `pace` itself steps nothing.
    await clock.hold();
    now += 3_000;
    host.pump();
    await clock.release();
    now += 250;
    host.pump();
    const after = await clock.pace();
    expect(after.tick).toBe(stalled.tick + 2);
    expect(after.pacedMs).toBe(stalled.pacedMs + 250);
  });

  it("refuses every request in a tab that hosts no city", async () => {
    const { page, worker } = clockPair();
    serveClock(null, worker);
    await expect(new ClockClient(page).advance(1)).rejects.toThrow("hosts no city");
  });

  it("ignores requests that are not whole, non-negative step counts", () => {
    for (const steps of [-1, 1.5, "3", Number.NaN]) {
      expect(parseClockRequest({ channel: "clock", type: "advance", steps, requestId: 1 })).toBeNull();
    }
    expect(parseClockRequest({ channel: "saves", type: "hold", requestId: 1 })).toBeNull();
    expect(parseClockRequest({ channel: "clock", type: "advance", steps: 0, requestId: 1 })).toEqual({ channel: "clock", type: "advance", steps: 0, requestId: 1 });
  });

  it("steps nothing while the tab is hidden, and goes on at the same speed from when it shows, the time away not caught up", async () => {
    const { client, host: hostEnd } = memoryTransportPair();
    let now = 0;
    const host = new SimHost(createBareState(3), hostEnd, () => now);
    const mirror = new SimMirror(client, "p1");
    const { page, worker } = clockPair();
    serveClock(host, worker);
    const clock = new ClockClient(page);
    const settled = mirror.sendCommandSettled("SetSpeed", { speed: 4 });
    now += 100;
    host.pump();
    await expect(settled).resolves.toEqual({ ok: true });
    const before = mirror.state?.tick ?? -1;
    expect(before).toBeGreaterThan(0);

    await clock.setHidden(true);
    expect(host.isHidden).toBe(true);
    for (let i = 0; i < 100; i++) {
      now += 60_000;
      host.pump();
    }
    expect(mirror.state?.tick).toBe(before);

    await clock.setHidden(false);
    now += 100;
    host.pump();
    // 100 ms at 4x is four steps, as if the hour and a half away had not passed.
    expect(mirror.state?.tick).toBe(before + 4);
    expect(mirror.state?.speed).toBe(4);
  });

  it("keeps a test's hold when the tab hides and shows, and its own stop when a test releases", async () => {
    const { client, host: hostEnd } = memoryTransportPair();
    let now = 0;
    const host = new SimHost(createBareState(3), hostEnd, () => now);
    const mirror = new SimMirror(client, "p1");
    const { page, worker } = clockPair();
    serveClock(host, worker);
    const clock = new ClockClient(page);
    const pumpFor = (ms: number): void => {
      for (let t = 0; t < ms; t += 100) {
        now += 100;
        host.pump();
      }
    };

    await clock.hold();
    await clock.setHidden(true);
    await clock.setHidden(false);
    pumpFor(1_000);
    expect(mirror.state?.tick).toBe(0);
    // An advance still runs while hidden: a test says how many steps.
    await clock.setHidden(true);
    await expect(clock.advance(5)).resolves.toBe(5);
    await clock.release();
    pumpFor(1_000);
    expect(mirror.state?.tick).toBe(5);
    await clock.setHidden(false);
    pumpFor(1_000);
    expect(mirror.state?.tick).toBe(15);
  });

  it("ignores a visibility message without a yes or no", () => {
    expect(parseClockRequest({ channel: "clock", type: "hidden", requestId: 1 })).toBeNull();
    expect(parseClockRequest({ channel: "clock", type: "hidden", hidden: "yes", requestId: 1 })).toBeNull();
    expect(parseClockRequest({ channel: "clock", type: "hidden", hidden: false, requestId: 1 })).toEqual({ channel: "clock", type: "hidden", hidden: false, requestId: 1 });
  });
});
