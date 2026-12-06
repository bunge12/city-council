// Local saves against an in-memory IndexedDB, with the same SimHost the
// worker runs.
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import {
  LOG_LIVE_LIMIT,
  LOG_PAGE_SIZE,
  MAX_PENDING_COMMANDS,
  PROTOCOL_VERSION,
  SNAPSHOT_VERSION,
  DERIVED_STAGES,
  createState,
  deserialize,
  hashState,
  replay,
  runJob,
  serialize,
  type FromSimMessage,
} from "@city-council/sim";
import { PUMP_INTERVAL_MS, SimHost } from "../src/protocol/host";
import { HostJobs, type FromJobWorker, type JobPort } from "../src/protocol/jobs";
import { bufferUntilListening, memoryTransportPair, type SimTransport } from "../src/protocol/transport";
import { SAVES_CHANNEL, parseLoadFile, parseSaveRequest, type FromSaver, type LoadFileMessage, type SaveStatus } from "../src/save/channel";
import { cityFileName, cityNameFromFile, uniqueCityName, wantsExportReminder } from "../src/save/city-file";
import { NEW_CITY_SEED } from "../src/save/config";
import { openLatestCity, openLoadedFile } from "../src/save/load";
import { SaveClient, fetchCityFile, takeLoadAddress } from "../src/save/page";
import { cityFromWorkerName, cityLockName, claimCity, loadsFileFromWorkerName, workerName, type LockManagerLike } from "../src/save/lock";
import { Saver } from "../src/save/saver";
import { CityStore, type CityMeta } from "../src/save/store";

const openStore = () => CityStore.open(new IDBFactory());

function meta(id: string, tick: number, savedAt: number, name = id): CityMeta {
  return { id, name, seed: 4, tick, savedAt };
}

function snapshotAt(tick: number, seed = 4): Uint8Array {
  const state = createState(seed);
  state.tick = tick;
  return serialize(state);
}

function damaged(bytes: Uint8Array): Uint8Array {
  const copy = bytes.slice();
  copy[copy.length - 3] = (copy[copy.length - 3] ?? 0) ^ 0xff;
  return copy;
}

function newer(bytes: Uint8Array): Uint8Array {
  const copy = bytes.slice();
  new DataView(copy.buffer).setUint16(6, SNAPSHOT_VERSION + 1, true);
  return copy;
}

let ids = 0;
const nextId = () => `new-${++ids}`;

describe("CityStore", () => {
  it("lists cities most recently saved first", async () => {
    const store = await openStore();
    await store.save(meta("a", 1, 100), snapshotAt(1));
    await store.save(meta("b", 1, 300), snapshotAt(1));
    await store.save(meta("c", 1, 200), snapshotAt(1));
    expect((await store.list()).map((c) => c.id)).toEqual(["b", "c", "a"]);
  });

  it("keeps the latest snapshot and the one before it", async () => {
    const store = await openStore();
    for (const tick of [10, 20, 30]) await store.save(meta("a", tick, tick), snapshotAt(tick));
    const snapshots = await store.read("a");
    expect(deserialize(snapshots?.latest ?? new Uint8Array()).state.tick).toBe(30);
    expect(deserialize(snapshots?.previous ?? new Uint8Array()).state.tick).toBe(20);
    expect((await store.list())[0]).toEqual({ ...meta("a", 30, 30), createdAt: 10 });
    expect(await store.read("missing")).toBeNull();
  });

  it("keeps list fields a save leaves out, and records when a city was first stored", async () => {
    const store = await openStore();
    await store.save(meta("a", 1, 100), snapshotAt(1));
    await store.touch("a", { exportedAt: 150, openedAt: 120 });
    await store.save(meta("a", 2, 200), snapshotAt(2));
    expect((await store.list())[0]).toEqual({ ...meta("a", 2, 200), createdAt: 100, exportedAt: 150, openedAt: 120 });
    await store.touch("missing", { openedAt: 1 });
    expect(await store.list()).toHaveLength(1);
  });

  it("refuses to add a city under an id that is taken", async () => {
    const store = await openStore();
    await store.save(meta("a", 1, 100), snapshotAt(1));
    await expect(store.add(meta("a", 9, 900), snapshotAt(9))).rejects.toBeTruthy();
    expect((await store.list())[0]?.tick).toBe(1);
    expect(deserialize((await store.read("a"))?.latest ?? new Uint8Array()).state.tick).toBe(1);
  });

  it("does not let a damaged latest snapshot push out the good one before it", async () => {
    const store = await openStore();
    await store.save(meta("a", 10, 1), snapshotAt(10));
    await store.save(meta("a", 20, 2), damaged(snapshotAt(20)));
    await store.save(meta("a", 30, 3), snapshotAt(30));
    const snapshots = await store.read("a");
    expect(deserialize(snapshots?.latest ?? new Uint8Array()).state.tick).toBe(30);
    expect(deserialize(snapshots?.previous ?? new Uint8Array()).state.tick).toBe(10);
  });
});

describe("openLatestCity", () => {
  it("starts a new city when nothing is saved", async () => {
    const city = await openLatestCity(await openStore(), nextId);
    expect(city.from).toBe("new city");
    expect(city.state.seed).toBe(NEW_CITY_SEED);
    expect(city.problem).toBeNull();
  });

  it("opens the most recently saved city at its saved tick", async () => {
    const store = await openStore();
    await store.save(meta("old", 5, 1), snapshotAt(5));
    await store.save(meta("recent", 77, 2, "Riverside"), snapshotAt(77));
    const city = await openLatestCity(store, nextId);
    expect(city).toMatchObject({ id: "recent", name: "Riverside", from: "latest save", problem: null });
    expect(city.state.tick).toBe(77);
  });

  it("opens the most recently opened city, not the most recently saved", async () => {
    const store = await openStore();
    await store.save(meta("imported", 5, 10), snapshotAt(5));
    await store.touch("imported", { openedAt: 50 });
    // The tab that imported it saves its old city on the way out.
    await store.save({ ...meta("old", 9, 60), openedAt: 1 }, snapshotAt(9));
    expect((await openLatestCity(store, nextId)).id).toBe("imported");
  });

  it("reports a damaged latest save and goes back to the previous good one", async () => {
    const store = await openStore();
    await store.save(meta("a", 10, 1, "Harbour"), snapshotAt(10));
    await store.save(meta("a", 20, 2, "Harbour"), damaged(snapshotAt(20)));
    const city = await openLatestCity(store, nextId);
    expect(city.from).toBe("previous save");
    expect(city.id).toBe("a");
    expect(city.state.tick).toBe(10);
    expect(city.problem).toMatch(/latest save of "Harbour" could not be used/);
    expect(city.problem).toMatch(/damaged/);
    expect(city.problem).toMatch(/from tick 10/);
    // Both snapshots are still there until the next save replaces the damaged one.
    const snapshots = await store.read("a");
    expect(deserialize(snapshots?.previous ?? new Uint8Array()).state.tick).toBe(10);
  });

  it("refuses a save from a newer version and leaves it untouched", async () => {
    const store = await openStore();
    await store.save(meta("a", 10, 1, "Harbour"), snapshotAt(10));
    const fromTheFuture = newer(snapshotAt(20));
    await store.save(meta("a", 20, 2, "Harbour"), fromTheFuture);
    const before = await store.read("a");
    const city = await openLatestCity(store, nextId);
    expect(city.from).toBe("new city");
    expect(city.id).not.toBe("a");
    expect(city.problem).toMatch(/Could not open "Harbour"\. This save is from a newer version of the game/);
    expect(city.problem).toMatch(/left as it is/);
    expect(await store.read("a")).toEqual(before);
    expect(Array.from((await store.read("a"))?.latest ?? [])).toEqual(Array.from(fromTheFuture));
  });

  it("starts a new city when there is no good snapshot, and leaves the damaged one alone", async () => {
    const store = await openStore();
    await store.save(meta("a", 10, 1), damaged(snapshotAt(10)));
    // The store never keeps a damaged snapshot as the previous one.
    await store.save(meta("a", 20, 2), damaged(snapshotAt(20)));
    const before = await store.read("a");
    expect(before?.previous).toBeNull();
    const city = await openLatestCity(store, nextId);
    expect(city.from).toBe("new city");
    expect(city.id).not.toBe("a");
    expect(city.problem).toMatch(/Could not open "a"\. This save is damaged/);
    expect(await store.read("a")).toEqual(before);
  });

  // The page generates its terrain from this seed while the worker does (#203),
  // and puts up the loading screen for a saved city (#327).
  describe("names the seed it opens before the city is made, and whether it is saved", () => {
    it("for a new city", async () => {
      const seeds: number[] = [];
      const saved: boolean[] = [];
      const city = await openLatestCity(await openStore(), nextId, null, (seed, s) => {
        seeds.push(seed);
        saved.push(s);
      });
      expect(seeds).toEqual([NEW_CITY_SEED]);
      expect(saved).toEqual([false]);
      expect(city.state.seed).toBe(NEW_CITY_SEED);
    });

    it("for a saved city, from its listing", async () => {
      const store = await openStore();
      await store.save({ ...meta("a", 10, 1), seed: 9 }, snapshotAt(10, 9));
      const seeds: [number, boolean][] = [];
      const city = await openLatestCity(store, nextId, null, (seed, saved) => seeds.push([seed, saved]));
      expect(seeds).toEqual([[9, true]]);
      expect(city.state.seed).toBe(9);
    });

    it("for both cities when a save cannot be opened and a new one starts", async () => {
      const store = await openStore();
      await store.save({ ...meta("a", 10, 1), seed: 9 }, damaged(snapshotAt(10, 9)));
      const seeds: [number, boolean][] = [];
      const city = await openLatestCity(store, nextId, null, (seed, saved) => seeds.push([seed, saved]));
      expect(city.from).toBe("new city");
      expect(seeds).toEqual([
        [9, true],
        [NEW_CITY_SEED, false],
      ]);
    });
  });
});

describe("SaveClient", () => {
  it("hands each opening seed to its listeners with whether it is saved, and does not take it for a status", () => {
    const saves = pair<FromSaver>();
    const client = new SaveClient(saves.page);
    const seeds: [number, boolean][] = [];
    const statuses: SaveStatus[] = [];
    client.onOpening((seed, saved) => seeds.push([seed, saved]));
    client.subscribe((status) => statuses.push(status));
    saves.worker.send({ channel: SAVES_CHANNEL, type: "opening", seed: 42, saved: true, requestId: null });
    saves.worker.send({ channel: SAVES_CHANNEL, type: "opening", seed: 7, saved: false, requestId: null });
    expect(seeds).toEqual([
      [42, true],
      [7, false],
    ]);
    expect(statuses).toEqual([]);
    expect(client.status).toBeNull();
  });

  it("hands each loading stage to its listeners, and drops one prepareDerived does not name (#327)", () => {
    const saves = pair<FromSaver>();
    const client = new SaveClient(saves.page);
    const stages: string[] = [];
    client.onLoading((stage) => stages.push(stage));
    for (const stage of DERIVED_STAGES) saves.worker.send({ channel: SAVES_CHANNEL, type: "loading", stage, requestId: null });
    saves.worker.send({ channel: SAVES_CHANNEL, type: "loading", stage: "nonsense", requestId: null } as unknown as FromSaver);
    expect(stages).toEqual([...DERIVED_STAGES]);
  });

  it("hands each step of reading the save to its listeners, and takes none for a status or a stage (#450)", () => {
    const saves = pair<FromSaver>();
    const client = new SaveClient(saves.page);
    const steps: string[] = [];
    const stages: string[] = [];
    client.onReading((step) => steps.push(step));
    client.onLoading((stage) => stages.push(stage));
    saves.worker.send({ channel: SAVES_CHANNEL, type: "reading", step: "store opened", requestId: null });
    saves.worker.send({ channel: SAVES_CHANNEL, type: "reading", step: 3, requestId: null } as unknown as FromSaver);
    saves.worker.send({ channel: SAVES_CHANNEL, type: "reading", step: "lock held", requestId: null });
    expect(steps).toEqual(["store opened", "lock held"]);
    expect(stages).toEqual([]);
    expect(client.status).toBeNull();
  });
});

/** A host and saver wired as the worker wires them, with a fake clock. */
async function hostCity(store: CityStore, wall = { now: 1_000 }, jobs: HostJobs | null = null) {
  const city = await openLatestCity(store, nextId);
  const sim = memoryTransportPair();
  const saves = pair<FromSaver>();
  let now = 0;
  const host = new SimHost(city.state, sim.host, () => now, city.pagedLog, null, jobs);
  const statuses: SaveStatus[] = [];
  saves.page.onMessage((m) => m.type === "status" && statuses.push(m.status));
  const saver = new Saver({
    store,
    host,
    transport: saves.worker,
    city: { id: city.id, name: city.name },
    logPagesStored: city.logPagesStored,
    loadedFrom: city.from,
    problem: city.problem,
    wallClock: () => wall.now,
    makeId: nextId,
  });
  const messages: FromSimMessage[] = [];
  sim.client.onMessage((m) => messages.push(m));
  await saver.start();
  const run = (ms: number) => {
    for (let t = 0; t < ms; t += PUMP_INTERVAL_MS) {
      now += PUMP_INTERVAL_MS;
      host.pump();
    }
  };
  const command = (seq: number, type = "NoOp", payload: unknown = {}) =>
    sim.client.send({ v: PROTOCOL_VERSION, type: "command", command: { seq, playerId: "p1", type, payload } });
  return { city, host, saver, saves, statuses, run, command, messages };
}

/** Two synchronous ends for the saves channel. */
function pair<FromWorker>() {
  const toWorker = new Set<(m: unknown) => void>();
  const toPage = new Set<(m: FromWorker) => void>();
  const page: SimTransport<unknown, FromWorker> = {
    send: (m) => toWorker.forEach((h) => h(structuredClone(m))),
    onMessage: (h) => (toPage.add(h), () => void toPage.delete(h)),
  };
  const worker: SimTransport<FromWorker, unknown> = {
    send: (m) => toPage.forEach((h) => h(structuredClone(m))),
    onMessage: (h) => (toWorker.add(h), () => void toWorker.delete(h)),
  };
  return { page, worker };
}

/** A job worker that answers only when the test says: `answer` runs every job sent so far and posts their outputs. */
function heldJobWorker(): { port: JobPort; answer(): void } {
  let toHost: ((message: FromJobWorker) => void) | null = null;
  const sent: { id: number; kind: string; input: Parameters<typeof runJob>[1] }[] = [];
  return {
    port: {
      post: (message) => void sent.push(structuredClone(message)),
      onMessage: (handler) => {
        toHost = handler;
        handler({ type: "ready" });
      },
    },
    answer: () => {
      for (const job of sent.splice(0)) toHost?.({ type: "done", id: job.id, output: runJob(job.kind, job.input), ms: 1 });
    },
  };
}

describe("saving a city with a background job in flight (M5-11)", () => {
  it("waits for the job worker, then stores the job's output, and the city loaded from it lands the job on its tick", async () => {
    const store = await openStore();
    const worker = heldJobWorker();
    const wall = { now: 1_000 };
    const first = await hostCity(store, wall, new HostJobs(worker.port, () => wall.now));
    first.command(1, "RunTestJob", { elements: 500 });
    first.run(200);
    const job = first.city.state.jobs.flight[0];
    expect(job).toBeDefined();
    expect(first.host.jobsRunning).toBe(true);
    let saved = false;
    const saving = first.saver.save("manual").then(() => (saved = true));
    await new Promise((resolve) => setTimeout(resolve, 5));
    // Still waiting for the worker: nothing is written.
    expect(saved).toBe(false);
    worker.answer();
    await saving;
    const last = first.statuses.at(-1)?.lastSave;
    // Timed by the host's clock, which this test does not move.
    expect(last?.jobWaitMs).toBe(0);
    expect(last?.tick).toBe(first.host.tick);

    const second = await hostCity(store);
    const loaded = second.city.state;
    expect(loaded.jobs.flight[0]?.output).toEqual({ sum: Uint32Array.of((499 * 500) / 2) });
    // The worker the second host has never ran the job: the stored output lands it.
    second.run(100 * 40);
    expect(loaded.jobs.sumLanded).toBe(job?.land);
    expect(loaded.jobs.sumResult).toBe((499 * 500) / 2);
  });
});

describe("an autosave with a background job in flight (#628)", () => {
  it("lets the city step on while it waits for the job worker, and stores the city of the tick it was asked on", async () => {
    const store = await openStore();
    const worker = heldJobWorker();
    const wall = { now: 1_000 };
    const first = await hostCity(store, wall, new HostJobs(worker.port, () => wall.now));
    first.command(1, "RunTestJob", { elements: 500 });
    first.run(200);
    const job = first.city.state.jobs.flight.find((j) => j.kind === "sum");
    expect(job).toBeDefined();
    expect(first.host.jobsRunning).toBe(true);
    const savedTick = first.host.tick;
    const copies = vi.spyOn(first.host, "startSave");
    let saved = false;
    const saving = first.saver.save("autosave").then(() => (saved = true));
    // The host holds no step for the autosave: the city runs on to the land tick, where its own step waits.
    expect(first.host.finishingJobs).toBe(false);
    first.run(300);
    expect(first.host.tick).toBeGreaterThan(savedTick);
    // The next autosave, while this one still waits, copies nothing: a worker that never answers piles up no copies.
    const skipped = first.saver.save("autosave");
    expect(copies).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(saved).toBe(false);
    worker.answer();
    await Promise.all([saving, skipped]);
    const last = first.statuses.at(-1)?.lastSave;
    expect(last?.reason).toBe("autosave");
    expect(last?.tick).toBe(savedTick);
    expect(first.statuses.at(-1)?.saveError).toBeNull();

    const second = await hostCity(store);
    const loaded = second.city.state;
    expect(loaded.tick).toBe(savedTick);
    expect(loaded.jobs.flight.find((j) => j.kind === "sum")?.output).toEqual({ sum: Uint32Array.of((499 * 500) / 2) });
    second.run(100 * 40);
    expect(loaded.jobs.sumLanded).toBe(job?.land);
  });
});

describe("switching city with a background job in flight (M5-11)", () => {
  it("writes the running city's save before the switch, though the save waits for the job worker", async () => {
    const store = await openStore();
    const worker = heldJobWorker();
    const first = await hostCity(store, { now: 1_000 }, new HostJobs(worker.port, () => 0));
    first.command(1, "RunTestJob", { elements: 500 });
    first.run(200);
    expect(first.host.jobsRunning).toBe(true);
    const order: string[] = [];
    first.saves.page.onMessage((m) => {
      if (m.type === "status" && m.status.lastSave?.reason === "switching city") order.push("saved");
      if (m.type === "switched") order.push("switched");
    });
    const switching = first.saver.newCity("Next", 77, 9);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(order).toEqual([]);
    worker.answer();
    await switching;
    expect(order[0]).toBe("saved");
    expect(order).toContain("switched");
  });
});

describe("saving and loading a hosted city", () => {
  it("resumes at the saved tick with the activity log intact", async () => {
    const store = await openStore();
    const first = await hostCity(store);
    first.command(1);
    first.run(1000);
    first.command(2, "SetSpeed", { speed: 2 });
    first.run(1000);
    await first.saver.save("manual");
    const savedTick = first.host.tick;
    const savedLog = structuredClone(first.host.fullLog);
    expect(savedTick).toBe(29);
    expect(savedLog.map((e) => e.type)).toEqual(["NoOp", "SetSpeed"]);
    expect(first.statuses.at(-1)?.lastSave).toEqual({ tick: savedTick, savedAt: 1_000, reason: "manual", jobWaitMs: 0 });

    const second = await hostCity(store);
    expect(second.city.from).toBe("latest save");
    expect(second.host.tick).toBe(savedTick);
    expect(second.host.fullLog).toEqual(savedLog);
    const snapshot = second.messages.find((m) => m.type === "snapshot");
    expect(snapshot).toBeUndefined(); // nothing asked yet
  });

  it("keeps the entries the host read out of live state, and they replay to the saved hash", async () => {
    const store = await openStore();
    const first = await hostCity(store);
    let seq = 1;
    while (first.host.fullLog.length <= LOG_LIVE_LIMIT + 50) {
      for (let i = 0; i < MAX_PENDING_COMMANDS; i++) first.command(seq++);
      first.run(100);
    }
    await first.saver.save("autosave");
    const fullLog = structuredClone(first.host.fullLog);

    const second = await hostCity(store);
    expect(second.host.fullLog).toEqual(fullLog);
    const bytes = (await store.read(second.city.id))?.latest ?? new Uint8Array();
    const { state } = deserialize(bytes);
    expect(state.logOffset).toBeGreaterThan(0);
    expect(hashState(replay(state.seed, second.host.fullLog, state.tick))).toBe(hashState(state));
  });

  /** Sends full queues of NoOps until `pages` log pages have left live state. */
  function fillPages(city: Awaited<ReturnType<typeof hostCity>>, pages: number, from = 1): number {
    let seq = from;
    while (city.host.fullLog.length < LOG_LIVE_LIMIT + 1 + (pages - 1) * LOG_PAGE_SIZE) {
      for (let i = 0; i < MAX_PENDING_COMMANDS; i++) city.command(seq++);
      city.run(100);
    }
    return seq;
  }

  it("writes each log page once, and a save holds only the live part of the log", async () => {
    const store = await openStore();
    const city = await hostCity(store);
    const seq = fillPages(city, 1);
    await city.saver.save("autosave");
    const first = (await store.read(city.city.id))?.latest ?? new Uint8Array();
    expect(deserialize(first)).toMatchObject({ logDetached: true, pagedLog: [] });
    expect(deserialize(first).state.logOffset).toBe(LOG_PAGE_SIZE);
    const page0 = await store.readLogPages(city.city.id, 1);
    expect(page0?.[0]?.entries).toEqual(city.host.fullLog.slice(0, LOG_PAGE_SIZE));

    // Two more pages leave live state. The save is no bigger for it, and
    // the next save hands the store only the two new pages.
    fillPages(city, 3, seq);
    const written: number[] = [];
    const save = store.save.bind(store);
    store.save = (meta, bytes, pages = []) => {
      written.push(...pages.map((p) => p.index));
      return save(meta, bytes, pages);
    };
    await city.saver.save("autosave");
    await city.saver.save("autosave");
    expect(written).toEqual([1, 2]);
    const third = (await store.read(city.city.id))?.latest ?? new Uint8Array();
    expect(deserialize(third).state.logOffset).toBe(3 * LOG_PAGE_SIZE);
    expect(third.byteLength).toBeLessThan(first.byteLength * 1.1);
    expect(third.byteLength).toBeLessThan(city.host.snapshotBytes().byteLength / 1.5);

    const again = await hostCity(store);
    expect(again.city.from).toBe("latest save");
    expect(again.city.logPagesStored).toBe(3);
    expect(again.host.fullLog).toEqual(city.host.fullLog);
  });

  it("goes back to the save before when a log page is missing", async () => {
    const store = await openStore();
    const city = await hostCity(store);
    const seq = fillPages(city, 1);
    await city.saver.save("autosave");
    const goodTick = city.host.tick;
    const goodLog = structuredClone(city.host.fullLog);
    fillPages(city, 2, seq);
    await city.saver.save("autosave");
    // Lose page 1, which only the latest save needs.
    const read = store.readLogPages.bind(store);
    store.readLogPages = async (id, count) => (count > 1 ? null : read(id, count));

    const again = await hostCity(store);
    expect(again.city.from).toBe("previous save");
    expect(again.city.problem).toMatch(/part of its activity log is missing/);
    expect(again.host.tick).toBe(goodTick);
    expect(again.host.fullLog).toEqual(goodLog);
  });

  it("opens a save that still has its paged log inside, and moves it to pages on the next save", async () => {
    const store = await openStore();
    const city = await hostCity(store);
    fillPages(city, 2);
    // As a build from before log pages wrote it, and as an imported file is stored.
    await store.save(meta(city.city.id, city.host.tick, 5_000, city.city.name), city.host.snapshotBytes());

    const again = await hostCity(store);
    expect(again.city.logPagesStored).toBe(0);
    expect(again.host.fullLog).toEqual(city.host.fullLog);
    await again.saver.save("manual");
    expect(deserialize((await store.read(city.city.id))?.latest ?? new Uint8Array()).logDetached).toBe(true);
    expect(await store.readLogPages(city.city.id, 2)).toHaveLength(2);

    const third = await hostCity(store);
    expect(third.city.logPagesStored).toBe(2);
    expect(third.host.fullLog).toEqual(city.host.fullLog);
  });

  it("writes an autosave in parts, of the city as it was when the save was asked for", async () => {
    const store = await openStore();
    const { saver, run, host, command, city } = await hostCity(store);
    command(1);
    run(500);
    const tick = host.tick;
    const expected = host.saveBytes(0).bytes;
    const steps = vi.spyOn(host, "startSave");
    const timers = vi.spyOn(globalThis, "setTimeout");
    const saved = saver.save("autosave");
    // The sim runs on while the parts are written.
    command(2);
    command(3, "SetSpeed", { speed: 4 });
    run(2000);
    await saved;
    // A pause the length of a pump after each part but the last: the arrays
    // found, the JSON written, then the bytes laid out and summed, which for
    // a city this small fit in one part (issue #204).
    expect(timers.mock.calls.filter(([, ms]) => ms === PUMP_INTERVAL_MS)).toHaveLength(2);
    timers.mockRestore();
    expect(steps).toHaveBeenCalledTimes(1);
    expect(host.tick).toBeGreaterThan(tick);
    const stored = await store.read(city.id);
    expect(stored?.latest).toEqual(expected);
    expect((await store.list())[0]?.tick).toBe(tick);
  });

  it("does not hold a save the player asked for behind the pauses of an autosave", async () => {
    const store = await openStore();
    const { saver, run, host } = await hostCity(store);
    const timers = vi.spyOn(globalThis, "setTimeout");
    const a = saver.save("autosave");
    run(500);
    // Asked for before the autosave's first part has run.
    const b = saver.save("manual");
    await Promise.all([a, b]);
    expect(timers.mock.calls.filter(([, ms]) => ms === PUMP_INTERVAL_MS)).toHaveLength(0);
    timers.mockRestore();
    expect((await store.list())[0]?.tick).toBe(host.tick);
  });

  it("serialises saves so the latest one is written last", async () => {
    const store = await openStore();
    const { saver, run, host } = await hostCity(store);
    const a = saver.save("autosave");
    run(500);
    const b = saver.save("manual");
    await Promise.all([a, b]);
    expect((await store.list())[0]?.tick).toBe(host.tick);
  });

  it("answers a save request from the page with the status after the write", async () => {
    const store = await openStore();
    const { saves, run } = await hostCity(store);
    run(300);
    const answer = new Promise<FromSaver>((resolve) => saves.page.onMessage((m) => m.requestId === 7 && resolve(m)));
    saves.page.send({ channel: SAVES_CHANNEL, type: "save", reason: "hidden", requestId: 7 });
    const message = await answer;
    if (message.type !== "status") throw new Error("expected a status");
    expect(message.status.lastSave).toMatchObject({ tick: 3, reason: "hidden" });
    expect(message.status.cities).toHaveLength(1);
  });

  it("reports a failed save and keeps going", async () => {
    const store = await openStore();
    const { saver, statuses } = await hostCity(store);
    store.close();
    await saver.save("manual");
    expect(statuses.at(-1)?.saveError).toMatch(/^Saving failed:/);
  });
});

/** Sends an export or import request and waits for its reply. */
function ask(saves: ReturnType<typeof pair<FromSaver>>, message: Record<string, unknown> & { requestId: number }) {
  return new Promise<FromSaver>((resolve) => {
    const off = saves.page.onMessage((m) => {
      if (m.requestId !== message.requestId || m.type === "status") return;
      off();
      resolve(m);
    });
    saves.page.send({ channel: SAVES_CHANNEL, ...message });
  });
}

async function exported(saves: ReturnType<typeof pair<FromSaver>>, requestId: number) {
  const reply = await ask(saves, { type: "export", requestId });
  if (reply.type !== "exported" || !reply.result.ok) throw new Error(`export failed: ${JSON.stringify(reply)}`);
  return reply.result;
}

async function imported(saves: ReturnType<typeof pair<FromSaver>>, requestId: number, fileName: string, bytes: Uint8Array) {
  const reply = await ask(saves, { type: "import", requestId, fileName, bytes: bytes.slice().buffer });
  if (reply.type !== "imported") throw new Error("expected an import reply");
  return reply.result;
}

const hashOf = (bytes: ArrayBuffer | Uint8Array) => hashState(deserialize(new Uint8Array(bytes)).state);

describe("city files", () => {
  it("names files after the city, and cities after the file", () => {
    expect(cityFileName("Riverside")).toBe("Riverside.city");
    expect(cityFileName('North/South: "Twin" Cities?')).toBe("North-South- -Twin- Cities-.city");
    expect(cityFileName("  ..  ")).toBe("city.city");
    expect(cityNameFromFile("Riverside.city")).toBe("Riverside");
    expect(cityNameFromFile("Riverside.CITY")).toBe("Riverside");
    expect(cityNameFromFile("backup.bin")).toBe("backup.bin");
    expect(cityNameFromFile(".city")).toBe("Imported city");
    expect(uniqueCityName("Riverside", ["Harbour"])).toBe("Riverside");
    expect(uniqueCityName("Riverside", ["Riverside", "Riverside 2"])).toBe("Riverside 3");
  });

  it("reminds after the interval since the last download, or since the city was made", () => {
    const day = 86_400_000;
    const city = { id: "a", name: "a", seed: 1, tick: 0, savedAt: 10 * day };
    expect(wantsExportReminder(city, 20 * day, day)).toBe(false); // nothing to count from yet
    expect(wantsExportReminder({ ...city, createdAt: 9 * day }, 9.5 * day, day)).toBe(false);
    expect(wantsExportReminder({ ...city, createdAt: 9 * day }, 10 * day, day)).toBe(true);
    expect(wantsExportReminder({ ...city, createdAt: 1 * day, exportedAt: 9.5 * day }, 10 * day, day)).toBe(false);
  });

  it("downloads the running city with the same hash and records when", async () => {
    const store = await openStore();
    const wall = { now: 1_000 };
    const { saves, run, command, host, city } = await hostCity(store, wall);
    command(1);
    run(700);
    wall.now = 5_000;
    const file = await exported(saves, 1);
    expect(file.fileName).toBe("New city.city");
    expect(file.tick).toBe(host.tick);
    expect(hashOf(file.bytes)).toBe(hashOf(host.snapshotBytes()));
    const meta = (await store.list()).find((c) => c.id === city.id);
    expect(meta).toMatchObject({ exportedAt: 5_000, createdAt: 1_000 });
  });

  it("downloads even when local saves are not available", async () => {
    const city = await openLatestCity(await openStore(), nextId);
    const saves = pair<FromSaver>();
    const host = new SimHost(city.state, memoryTransportPair().host, () => 0, city.pagedLog);
    new Saver({ store: null, host, transport: saves.worker, city, loadedFrom: city.from, problem: null, wallClock: () => 0 });
    expect(hashOf((await exported(saves, 1)).bytes)).toBe(hashOf(host.snapshotBytes()));
  });

  it("imports a file as a new city that opens next, with the same hash", async () => {
    const store = await openStore();
    const wall = { now: 1_000 };
    const first = await hostCity(store, wall);
    first.command(1, "NoOp", { note: "export me" });
    first.run(1_200);
    const file = await exported(first.saves, 1);

    // Another city is running and saving when the file comes back.
    wall.now = 2_000;
    const result = await imported(first.saves, 2, "My town.city", new Uint8Array(file.bytes));
    if (!result.ok) throw new Error(result.error);
    expect(result.city).toMatchObject({ name: "My town", tick: file.tick, openedAt: 2_000, exportedAt: 2_000 });
    expect(result.city.id).not.toBe(first.city.id);
    wall.now = 3_000;
    await first.saver.save("hidden");

    const second = await hostCity(store, wall);
    expect(second.city).toMatchObject({ id: result.city.id, name: "My town", from: "latest save" });
    expect(hashOf(second.host.snapshotBytes())).toBe(hashOf(file.bytes));
    expect(second.host.fullLog.map((e) => e.type)).toEqual(["NoOp"]);
  });

  it("imports the same file twice as two separate cities", async () => {
    const store = await openStore();
    const { saves } = await hostCity(store);
    const file = new Uint8Array((await exported(saves, 1)).bytes);
    const a = await imported(saves, 2, "Harbour.city", file);
    const b = await imported(saves, 3, "Harbour.city", file);
    if (!a.ok || !b.ok) throw new Error("import failed");
    expect(a.city.id).not.toBe(b.city.id);
    expect([a.city.name, b.city.name]).toEqual(["Harbour", "Harbour 2"]);
    expect(await store.list()).toHaveLength(3);
    expect(hashOf((await store.read(a.city.id))?.latest ?? new Uint8Array())).toBe(hashOf(file));
    expect(hashOf((await store.read(b.city.id))?.latest ?? new Uint8Array())).toBe(hashOf(file));
  });

  it.each([
    ["not a city", new TextEncoder().encode("hello, this is a text file"), /not a City Council save/],
    ["empty", new Uint8Array(), /not a City Council save/],
    ["truncated", "truncated", /cut short/],
    ["damaged", "damaged", /This file is damaged/],
    ["newer", "newer", /newer version of the game/],
  ] as const)("refuses a file that is %s and changes nothing", async (_, input, error) => {
    const store = await openStore();
    const { saves, statuses } = await hostCity(store);
    const good = new Uint8Array((await exported(saves, 1)).bytes);
    const bytes =
      input === "truncated" ? good.slice(0, good.length - 40)
      : input === "damaged" ? damaged(good)
      : input === "newer" ? newer(good)
      : input;
    const listBefore = await store.list();
    const statusesBefore = statuses.length;
    const result = await imported(saves, 2, "Riverside.city", bytes);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/^Could not import "Riverside\.city"\./);
    expect(result.error).toMatch(error);
    expect(await store.list()).toEqual(listBefore);
    expect(statuses.length).toBe(statusesBefore);
  });
});

// `?load=`: a city file opened in the page load that names it, without the
// import's reload. Playwright opens its fixtures this way (#227).
describe("opening a city file from the page's address", () => {
  const loadOf = (fileName: string, bytes: Uint8Array | null, error: string | null = null): LoadFileMessage => ({
    channel: SAVES_CHANNEL,
    type: "load",
    fileName,
    bytes: bytes ? bytes.slice().buffer : null,
    error,
  });

  it("reads the address and leaves the rest of the query as it was", () => {
    expect(takeLoadAddress("?webgl&debug&load=%2Fe2e%2FMy%20town.city")).toEqual({ address: "/e2e/My town.city", rest: "?webgl&debug" });
    expect(takeLoadAddress("?load=/a.city")).toEqual({ address: "/a.city", rest: "" });
    expect(takeLoadAddress("?webgl&preset=low")).toEqual({ address: null, rest: "?webgl&preset=low" });
    expect(takeLoadAddress("")).toEqual({ address: null, rest: "" });
    // A malformed escape is kept as it is rather than stopping the page.
    expect(takeLoadAddress("?load=%zz")).toEqual({ address: "%zz", rest: "" });
  });

  it("fetches a file on the same site, named after its path", async () => {
    const bytes = snapshotAt(3);
    const fetcher = vi.fn(async () => new Response(bytes.slice()));
    const file = await fetchCityFile("/e2e/Elm%20Street.city", "http://localhost:5173/?webgl", fetcher);
    expect(fetcher).toHaveBeenCalledWith(new URL("http://localhost:5173/e2e/Elm%20Street.city"));
    expect(file).toMatchObject({ fileName: "Elm Street.city", error: null });
    expect(Array.from(new Uint8Array(file.bytes ?? new ArrayBuffer(0)))).toEqual(Array.from(bytes));
  });

  it("does not fetch from another site, and says why a fetch failed", async () => {
    const fetcher = vi.fn(async () => new Response("no", { status: 404 }));
    expect(await fetchCityFile("https://example.com/a.city", "http://localhost:5173/", fetcher)).toMatchObject({
      fileName: "a.city",
      bytes: null,
      error: expect.stringMatching(/on this site/),
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(await fetchCityFile("/a.city", "http://localhost:5173/", fetcher)).toMatchObject({ bytes: null, error: "The server answered 404." });
    const offline = vi.fn(async (): Promise<Response> => { throw new Error("offline"); });
    expect((await fetchCityFile("/a.city", "http://localhost:5173/", offline)).error).toMatch(/could not be fetched: offline/);
    // The path keeps an escape the URL parser leaves alone, and naming the file must not throw on it.
    expect(await fetchCityFile("/a%25zz.city", "http://localhost:5173/", fetcher)).toMatchObject({ fileName: "a%zz.city" });
  });

  it("parses only a well-formed load message", () => {
    expect(parseLoadFile(loadOf("a.city", snapshotAt(1)))).not.toBeNull();
    expect(parseLoadFile(loadOf("a.city", null, "gone"))).not.toBeNull();
    expect(parseLoadFile({ channel: "saves", type: "load", fileName: "a.city", bytes: "nope", error: null })).toBeNull();
    expect(parseLoadFile({ channel: "saves", type: "import", requestId: 1, fileName: "a.city", bytes: new ArrayBuffer(4) })).toBeNull();
    // The saver does not take it for one of its requests.
    expect(parseSaveRequest(loadOf("a.city", snapshotAt(1)))).toBeNull();
  });

  it("names the worker so it waits for the file, and keeps the tab's city", () => {
    expect(loadsFileFromWorkerName(workerName("abc", true))).toBe(true);
    expect(loadsFileFromWorkerName(workerName(null, true))).toBe(true);
    expect(loadsFileFromWorkerName(workerName("abc"))).toBe(false);
    expect(cityFromWorkerName(workerName("abc", true))).toBe("abc");
    expect(cityFromWorkerName(workerName(null, true))).toBeNull();
  });

  it("stores the file as a new city and opens it, as an import does", async () => {
    const store = await openStore();
    await store.save({ ...meta("tab", 5, 1), openedAt: 1 }, snapshotAt(5));
    const bytes = snapshotAt(42, 7);
    const city = await openLoadedFile(store, loadOf("Elm Street.city", bytes), 2_000, nextId, "tab");
    expect(city).toMatchObject({ name: "Elm Street", from: "latest save", problem: null });
    expect(city.id).not.toBe("tab");
    expect(city.state.tick).toBe(42);
    expect(hashState(city.state)).toBe(hashState(deserialize(bytes).state));
    expect((await store.list()).find((c) => c.id === city.id)).toMatchObject({ seed: 7, openedAt: 2_000, exportedAt: 2_000 });
  });

  it.each([
    ["could not be fetched", null, "The server answered 404.", /^Could not open "Bad\.city"\. The server answered 404\.$/],
    ["is not a city", new TextEncoder().encode("hello"), null, /^Could not import "Bad\.city"\. .*not a City Council save/],
  ] as const)("opens the tab's city and says why when the file %s", async (_, bytes, error, problem) => {
    const store = await openStore();
    await store.save(meta("tab", 5, 1), snapshotAt(5));
    await store.save(meta("other", 9, 2), snapshotAt(9));
    const listBefore = await store.list();
    const city = await openLoadedFile(store, loadOf("Bad.city", bytes, error), 2_000, nextId, "tab");
    expect(city.id).toBe("tab");
    expect(city.problem).toMatch(problem);
    expect(await store.list()).toEqual(listBefore);
  });
});

async function switched(saves: ReturnType<typeof pair<FromSaver>>, request: Record<string, unknown> & { requestId: number }) {
  const reply = await ask(saves, request);
  if (reply.type !== "switched") throw new Error("expected a switched reply");
  return reply.result;
}

describe("switching cities from the city menu", () => {
  it("saves the running city and stores a new city from a seed that opens next", async () => {
    const store = await openStore();
    const wall = { now: 1_000 };
    const first = await hostCity(store, wall);
    first.run(800);
    const tickBefore = first.host.tick;
    wall.now = 2_000;
    const result = await switched(first.saves, { type: "new", requestId: 1, name: "  Harbour  ", seed: 4242 });
    if (!result.ok) throw new Error(result.error);
    expect(result.city).toMatchObject({ name: "Harbour", seed: 4242, tick: 0, openedAt: 2_000 });
    const list = await store.list();
    expect(list.find((c) => c.id === first.city.id)?.tick).toBe(tickBefore);
    // The tab closing saves the old city again on its way out.
    wall.now = 3_000;
    await first.saver.save("hidden");

    const second = await hostCity(store, wall);
    expect(second.city).toMatchObject({ id: result.city.id, name: "Harbour", from: "latest save" });
    expect(second.host.seed).toBe(4242);
    expect(second.host.tick).toBe(0);
    expect(hashOf(second.host.snapshotBytes())).toBe(hashState(createState(4242)));
  });

  it("names a new city uniquely and refuses a seed that is not a 32-bit integer", async () => {
    const store = await openStore();
    const { saves } = await hostCity(store);
    const a = await switched(saves, { type: "new", requestId: 1, name: "New city", seed: 1 });
    const b = await switched(saves, { type: "new", requestId: 2, name: "", seed: 2 });
    if (!a.ok || !b.ok) throw new Error("new city failed");
    expect([a.city.name, b.city.name]).toEqual(["New city 2", "New city 3"]);
    const listBefore = await store.list();
    for (const seed of [-1, 2 ** 32, 1.5]) {
      const bad = await switched(saves, { type: "new", requestId: 3, name: "Bad", seed });
      expect(bad.ok).toBe(false);
      if (!bad.ok) expect(bad.error).toMatch(/^Could not start a new city: seed must be an integer/);
    }
    expect((await store.list()).map((c) => c.id).sort()).toEqual(listBefore.map((c) => c.id).sort());
  });

  it("opens a saved city next, and refuses one that is not saved", async () => {
    const store = await openStore();
    const wall = { now: 1_000 };
    const first = await hostCity(store, wall);
    wall.now = 2_000;
    const made = await switched(first.saves, { type: "new", requestId: 1, name: "Harbour", seed: 9 });
    if (!made.ok) throw new Error(made.error);
    const second = await hostCity(store, wall);
    expect(second.city.id).toBe(made.city.id);

    wall.now = 3_000;
    const back = await switched(second.saves, { type: "open", requestId: 1, id: first.city.id });
    expect(back).toMatchObject({ ok: true, city: { id: first.city.id, openedAt: 3_000 } });
    expect((await hostCity(store, wall)).city.id).toBe(first.city.id);

    const missing = await switched(second.saves, { type: "open", requestId: 2, id: "nope" });
    expect(missing).toEqual({ ok: false, error: "Could not open the city: it is no longer saved in this browser." });
  });

  it("refuses to switch when local saves are not available", async () => {
    const city = await openLatestCity(await openStore(), nextId);
    const saves = pair<FromSaver>();
    const host = new SimHost(city.state, memoryTransportPair().host, () => 0, city.pagedLog);
    new Saver({ store: null, storeError: "no IndexedDB", host, transport: saves.worker, city, loadedFrom: city.from, problem: null, wallClock: () => 0 });
    expect(await switched(saves, { type: "new", requestId: 1, name: "x", seed: 1 })).toEqual({ ok: false, error: "Could not start a new city. no IndexedDB." });
    expect(await switched(saves, { type: "open", requestId: 2, id: "x" })).toEqual({ ok: false, error: "Could not open the city. no IndexedDB." });
  });
});

async function renamed(saves: ReturnType<typeof pair<FromSaver>>, requestId: number, name: string) {
  const reply = await ask(saves, { type: "rename", requestId, name });
  if (reply.type !== "renamed") throw new Error("expected a renamed reply");
  return reply.result;
}

describe("renaming the running city", () => {
  it("renames it in the list, the status, later saves and downloads, and keeps the name after a reload", async () => {
    const store = await openStore();
    const wall = { now: 1_000 };
    const first = await hostCity(store, wall);
    first.run(500);
    expect(await renamed(first.saves, 1, "  Riverside  ")).toEqual({ ok: true, name: "Riverside" });
    expect(first.statuses.at(-1)?.city.name).toBe("Riverside");
    expect(first.statuses.at(-1)?.cities.find((c) => c.id === first.city.id)?.name).toBe("Riverside");
    expect((await exported(first.saves, 2)).fileName).toBe("Riverside.city");

    await first.saver.save("manual");
    const listed = (await store.list()).find((c) => c.id === first.city.id);
    expect(listed).toMatchObject({ name: "Riverside", tick: first.host.tick });

    const again = await hostCity(store, wall);
    expect(again.city).toMatchObject({ id: first.city.id, name: "Riverside" });
  });

  it("keeps the new name when a tab with the old one saves the city", async () => {
    const store = await openStore();
    await store.save(meta("a", 1, 100, "Old"), snapshotAt(1));
    await store.touch("a", { name: "New" });
    await store.save(meta("a", 2, 200, "Old"), snapshotAt(2));
    expect((await store.list())[0]).toMatchObject({ name: "New", tick: 2 });
  });

  it("refuses an empty name, a name too long and another saved city's, and keeps the old one", async () => {
    const store = await openStore();
    const first = await hostCity(store);
    const made = await switched(first.saves, { type: "new", requestId: 1, name: "Harbour", seed: 9 });
    if (!made.ok) throw new Error(made.error);
    const name = first.city.name;

    expect(await renamed(first.saves, 2, "   ")).toEqual({ ok: false, error: "A city needs a name." });
    expect(await renamed(first.saves, 3, "x".repeat(61))).toEqual({ ok: false, error: "A city's name can be at most 60 characters." });
    expect(await renamed(first.saves, 4, "Harbour")).toEqual({ ok: false, error: 'Another saved city is called "Harbour".' });
    expect((await store.list()).find((c) => c.id === first.city.id)?.name).toBe(name);
    // Its own name is not another city's.
    expect(await renamed(first.saves, 5, name)).toEqual({ ok: true, name });
  });

  it("refuses to rename a city another tab runs, which would save its old name back", async () => {
    const store = await openStore();
    const first = await hostCity(store);
    await first.saver.save("manual");
    const saves = pair<FromSaver>();
    new Saver({
      store,
      host: null,
      elsewhere: { seed: 4, tick: 9 },
      transport: saves.worker,
      city: { id: first.city.id, name: first.city.name },
      loadedFrom: "latest save",
      problem: null,
      wallClock: () => 0,
    });
    expect(await renamed(saves, 1, "Elsewhere")).toEqual({ ok: false, error: `"${first.city.name}" is open in another tab. Rename it from there.` });
    expect((await store.list()).find((c) => c.id === first.city.id)?.name).toBe(first.city.name);
  });

  it("renames the running city when local saves are not available, for its downloads", async () => {
    const city = await openLatestCity(await openStore(), nextId);
    const saves = pair<FromSaver>();
    const host = new SimHost(city.state, memoryTransportPair().host, () => 0, city.pagedLog);
    new Saver({ store: null, storeError: "no IndexedDB", host, transport: saves.worker, city, loadedFrom: city.from, problem: null, wallClock: () => 0 });
    expect(await renamed(saves, 1, "Offline")).toEqual({ ok: true, name: "Offline" });
    expect((await exported(saves, 2)).fileName).toBe("Offline.city");
  });
});

describe("worker plumbing", () => {
  it("holds messages until something listens", () => {
    const { client, host } = memoryTransportPair();
    const buffered = bufferUntilListening(host);
    client.send({ v: PROTOCOL_VERSION, type: "requestSnapshot" });
    client.send({ v: PROTOCOL_VERSION, type: "requestSnapshot" });
    const seen: unknown[] = [];
    buffered.onMessage((m) => seen.push(m));
    client.send({ v: PROTOCOL_VERSION, type: "command", command: { seq: 1, playerId: "p", type: "NoOp", payload: {} } });
    expect(seen.map((m) => (m as { type: string }).type)).toEqual(["requestSnapshot", "requestSnapshot", "command"]);
  });

  it("parses only well-formed save requests", () => {
    expect(parseSaveRequest({ channel: "saves", type: "save", reason: "manual", requestId: 1 })).not.toBeNull();
    expect(parseSaveRequest({ channel: "saves", type: "export", requestId: 1 })).not.toBeNull();
    expect(parseSaveRequest({ channel: "saves", type: "import", requestId: 1, fileName: "a.city", bytes: new ArrayBuffer(4) })).not.toBeNull();
    expect(parseSaveRequest({ channel: "saves", type: "import", requestId: 1, fileName: "a.city", bytes: "nope" })).toBeNull();
    expect(parseSaveRequest({ channel: "saves", type: "export" })).toBeNull();
    expect(parseSaveRequest({ channel: "saves", type: "save", reason: "whenever", requestId: 1 })).toBeNull();
    expect(parseSaveRequest({ channel: "saves", type: "new", requestId: 1, name: "a", seed: 3 })).not.toBeNull();
    expect(parseSaveRequest({ channel: "saves", type: "new", requestId: 1, name: "a", seed: "3" })).toBeNull();
    expect(parseSaveRequest({ channel: "saves", type: "open", requestId: 1, id: "a" })).not.toBeNull();
    expect(parseSaveRequest({ channel: "saves", type: "open", requestId: 1 })).toBeNull();
    expect(parseSaveRequest({ channel: "saves", type: "rename", requestId: 1, name: "a" })).not.toBeNull();
    expect(parseSaveRequest({ channel: "saves", type: "rename", requestId: 1, name: 3 })).toBeNull();
    expect(parseSaveRequest({ v: PROTOCOL_VERSION, type: "requestSnapshot" })).toBeNull();
  });

  it("refuses a host whose paged log does not match the state", () => {
    const state = createState(1);
    state.logOffset = 3;
    expect(() => new SimHost(state, memoryTransportPair().host, () => 0, [])).toThrow(/pagedLog has 0 entries/);
  });
});

/** Web Locks as far as `claimCity` uses them: one holder per name, the rest wait in line. */
function fakeLocks(): LockManagerLike & { release(name: string): void } {
  const held = new Map<string, () => void>();
  const waiting = new Map<string, (() => void)[]>();
  return {
    request(name, { signal }, callback) {
      return new Promise((resolve, reject) => {
        const run = () => {
          const done = new Promise<void>((free) => held.set(name, free));
          void Promise.race([callback(), done]).then(resolve);
        };
        if (!held.has(name)) return run();
        const queue = waiting.get(name) ?? [];
        waiting.set(name, queue);
        queue.push(run);
        signal.addEventListener("abort", () => {
          queue.splice(queue.indexOf(run), 1);
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    },
    release(name) {
      held.get(name)?.();
      held.delete(name);
      waiting.get(name)?.shift()?.();
    },
  };
}

describe("one tab per city", () => {
  it("gives the city to the first worker and refuses the second", async () => {
    const locks = fakeLocks();
    expect(await claimCity("a", locks, 20)).toBe(true);
    expect(await claimCity("a", locks, 20)).toBe(false);
    // Another city is free.
    expect(await claimCity("b", locks, 20)).toBe(true);
  });

  it("waits out a holder that is on its way out, as after a reload", async () => {
    const locks = fakeLocks();
    expect(await claimCity("a", locks, 20)).toBe(true);
    const second = claimCity("a", locks, 5_000);
    locks.release(cityLockName("a"));
    expect(await second).toBe(true);
  });

  it("runs unguarded where the browser has no locks, or they fail", async () => {
    expect(await claimCity("a", undefined)).toBe(true);
    const broken: LockManagerLike = { request: () => Promise.reject(new DOMException("no", "SecurityError")) };
    expect(await claimCity("a", broken, 20)).toBe(true);
  });

  it("carries the tab's city to the worker in its name", () => {
    expect(cityFromWorkerName(workerName("abc-123"))).toBe("abc-123");
    expect(cityFromWorkerName(workerName(null))).toBeNull();
    expect(cityFromWorkerName("something else")).toBeNull();
  });

  it("opens the city the tab asks for, and the most recently opened one when that is gone", async () => {
    const store = await openStore();
    await store.save({ ...meta("a", 10, 1), openedAt: 1 }, snapshotAt(10));
    await store.save({ ...meta("b", 20, 2), openedAt: 2 }, snapshotAt(20));
    expect((await openLatestCity(store, nextId, "a")).id).toBe("a");
    expect((await openLatestCity(store, nextId, "gone")).id).toBe("b");
    expect((await openLatestCity(store, nextId)).id).toBe("b");
  });

  it("saves nothing and marks nothing from a tab the city is not running in", async () => {
    const store = await openStore();
    const first = await hostCity(store);
    first.run(1000);
    await first.saver.save("manual");
    const before = await store.read(first.city.id);
    const listed = await store.list();

    const saves = pair<FromSaver>();
    const replies: FromSaver[] = [];
    saves.page.onMessage((m) => replies.push(m));
    const blocked = new Saver({
      store,
      host: null,
      elsewhere: { seed: 4, tick: 9 },
      transport: saves.worker,
      city: { id: first.city.id, name: first.city.name },
      loadedFrom: "latest save",
      problem: null,
      wallClock: () => 9_000,
      makeId: nextId,
    });
    await blocked.start();
    await blocked.save("autosave");
    await blocked.exportCity(7);
    expect(await store.read(first.city.id)).toEqual(before);
    expect(await store.list()).toEqual(listed);
    const status = replies.findLast((m) => m.type === "status");
    expect(status?.type === "status" && status.status).toMatchObject({ openElsewhere: true, saveError: null, lastSave: null });
    const exported = replies.find((m) => m.type === "exported");
    expect(exported?.type === "exported" && exported.result).toMatchObject({ ok: false });

    // It can still start another city, which is stored and left for the reload.
    await blocked.newCity("Second", 77, 8);
    const switched = replies.find((m) => m.type === "switched");
    expect(switched?.type === "switched" && switched.result.ok).toBe(true);
    expect((await store.list()).map((c) => c.name)).toContain("Second");
    expect(await store.read(first.city.id)).toEqual(before);
  });
});
