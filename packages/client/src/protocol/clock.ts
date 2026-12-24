// Messages that hold the worker's clock and step the sim by hand, for tests
// (issue #224), and that stop it while the page's tab is hidden. Like saves,
// this is local hosting, not the sim protocol: the messages share the
// worker's port and are told apart by `channel`.
import type { SimHost } from "./host";
import type { SimTransport } from "./transport";

export const CLOCK_CHANNEL = "clock";

/**
 * Page to worker. `hold` stops the clock stepping the sim, `advance` runs
 * steps, `release` hands back to the clock. `holdJobs` keeps the job
 * worker's outputs back, as if it were slow, until `releaseJobs` (M5-11).
 * `hidden` says whether the player cannot see the city, with the tab hidden or
 * the loading screen up: the clock stops while it is.
 * `pace` changes nothing and only asks for the reply's figures (#775).
 */
export type ToClock =
  | { channel: typeof CLOCK_CHANNEL; type: "hold"; requestId: number }
  | { channel: typeof CLOCK_CHANNEL; type: "release"; requestId: number }
  | { channel: typeof CLOCK_CHANNEL; type: "holdJobs"; requestId: number }
  | { channel: typeof CLOCK_CHANNEL; type: "releaseJobs"; requestId: number }
  | { channel: typeof CLOCK_CHANNEL; type: "hidden"; hidden: boolean; requestId: number }
  | { channel: typeof CLOCK_CHANNEL; type: "advance"; steps: number; requestId: number }
  | { channel: typeof CLOCK_CHANNEL; type: "pace"; requestId: number };

/**
 * Worker to page, after the request. `tick` is the sim's tick once it is
 * done. It is sent after the delta an `advance` produced, on the same port,
 * so the page's copy holds that delta when this arrives. `ok` is false when
 * this tab hosts no city. `pacedMs` is the host's `paced`, read with `tick`
 * in the worker, so the two agree however late the page takes them.
 */
export interface FromClock {
  channel: typeof CLOCK_CHANNEL;
  type: "done";
  requestId: number;
  ok: boolean;
  tick: number;
  pacedMs: number;
}

export function isClockMessage(data: unknown): boolean {
  return typeof data === "object" && data !== null && (data as { channel?: unknown }).channel === CLOCK_CHANNEL;
}

/** Checks a message the worker received on the clock channel. */
export function parseClockRequest(raw: unknown): ToClock | null {
  if (!isClockMessage(raw)) return null;
  const message = raw as Record<string, unknown>;
  const requestId = message["requestId"];
  if (typeof requestId !== "number") return null;
  switch (message["type"]) {
    case "hold":
      return { channel: CLOCK_CHANNEL, type: "hold", requestId };
    case "release":
      return { channel: CLOCK_CHANNEL, type: "release", requestId };
    case "holdJobs":
      return { channel: CLOCK_CHANNEL, type: "holdJobs", requestId };
    case "releaseJobs":
      return { channel: CLOCK_CHANNEL, type: "releaseJobs", requestId };
    case "pace":
      return { channel: CLOCK_CHANNEL, type: "pace", requestId };
    case "hidden": {
      const hidden = message["hidden"];
      if (typeof hidden !== "boolean") return null;
      return { channel: CLOCK_CHANNEL, type: "hidden", hidden, requestId };
    }
    case "advance": {
      const steps = message["steps"];
      if (typeof steps !== "number" || !Number.isInteger(steps) || steps < 0) return null;
      return { channel: CLOCK_CHANNEL, type: "advance", steps, requestId };
    }
    default:
      return null;
  }
}

/** The worker's end: answers clock requests for `host`, or refuses them all when this tab hosts nothing. */
export function serveClock(host: SimHost | null, transport: SimTransport<FromClock, unknown>): void {
  transport.onMessage((raw) => {
    const request = parseClockRequest(raw);
    if (!request) return;
    const done = (): void => transport.send({ channel: CLOCK_CHANNEL, type: "done", requestId: request.requestId, ok: host !== null, tick: host?.tick ?? -1, pacedMs: host?.paced ?? 0 });
    if (!host) return done();
    switch (request.type) {
      case "hold":
        host.hold();
        return done();
      case "release":
        host.release();
        return done();
      case "holdJobs":
        host.holdJobs();
        return done();
      case "releaseJobs":
        host.releaseJobs();
        return done();
      case "pace":
        return done();
      case "hidden":
        host.setHidden(request.hidden);
        return done();
      case "advance":
        // Told once every step has run, after any wait for a job's output (M5-11).
        host.advance(request.steps, done);
    }
  });
}

/** A request as the page's end builds it, before its channel and id. */
type RequestBody = { type: "hold" | "release" | "holdJobs" | "releaseJobs" | "pace" } | { type: "advance"; steps: number } | { type: "hidden"; hidden: boolean };

/**
 * The page's end. Each call resolves with the sim's tick once the worker has
 * done it. Requests keep their order with the sim protocol's messages once
 * the worker hosts the city; before that each channel is held in its own
 * buffer, so a test sends `advance` only once the page has its first snapshot.
 */
export class ClockClient {
  private readonly transport: SimTransport<ToClock, FromClock>;
  private nextRequest = 1;
  private readonly waiting = new Map<number, (message: FromClock) => void>();
  private holding = false;

  constructor(transport: SimTransport<ToClock, FromClock>) {
    this.transport = transport;
    transport.onMessage((message) => {
      this.waiting.get(message.requestId)?.(message);
      this.waiting.delete(message.requestId);
    });
  }

  /** Stops the worker's clock: the sim steps only on `advance`, and commands wait for it. */
  hold(): Promise<number> {
    this.holding = true;
    return this.request({ type: "hold" });
  }

  /** True from a `hold` until the next `release`, as this page asked for them. */
  get held(): boolean {
    return this.holding;
  }

  /** Hands stepping back to the worker's clock. */
  release(): Promise<number> {
    this.holding = false;
    return this.request({ type: "release" });
  }

  /** Keeps the job worker's outputs back, so a step on a land tick waits (M5-11). */
  holdJobs(): Promise<number> {
    return this.request({ type: "holdJobs" });
  }

  /** Hands the job worker's outputs over again. */
  releaseJobs(): Promise<number> {
    return this.request({ type: "releaseJobs" });
  }

  /** Tells the worker whether the page's tab is hidden: its clock steps nothing while it is. */
  setHidden(hidden: boolean): Promise<number> {
    return this.request({ type: "hidden", hidden });
  }

  /**
   * The worker's tick and the real milliseconds its clock has paced the sim
   * for, read together in the worker. Two of these give the sim's rate as
   * the worker ran it, not as the page drew it (#775).
   */
  pace(): Promise<{ tick: number; pacedMs: number }> {
    return this.ask({ type: "pace" }).then((message) => ({ tick: message.tick, pacedMs: message.pacedMs }));
  }

  /** Runs `steps` steps and resolves once their delta is in the page's copy. */
  advance(steps: number): Promise<number> {
    return this.request({ type: "advance", steps });
  }

  private request(body: RequestBody): Promise<number> {
    return this.ask(body).then((message) => message.tick);
  }

  private ask(body: RequestBody): Promise<FromClock> {
    const requestId = this.nextRequest++;
    return new Promise((resolve, reject) => {
      this.waiting.set(requestId, (message) => (message.ok ? resolve(message) : reject(new Error("this tab hosts no city"))));
      this.transport.send({ channel: CLOCK_CHANNEL, requestId, ...body } as ToClock);
    });
  }
}
