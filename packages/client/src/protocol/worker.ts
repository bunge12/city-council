// Web Worker entry. Opens the saved city, hosts it, drives it from the
// worker's clock and saves it on an interval and when the page asks. City
// file downloads and imports go through the saver too.
import { creditMilestones, prepareDerived } from "@city-council/sim";
import { AUTOSAVE_INTERVAL_MS } from "../save/config";
import { SAVES_CHANNEL, isSaveMessage, parseLoadFile, type FromSaver, type LoadFileMessage } from "../save/channel";
import { newCityFallback, openLatestCity, openLoadedFile, type OpenedCity } from "../save/load";
import { claimCity, startFromWorkerName } from "../save/lock";
import { Saver } from "../save/saver";
import { CityStore } from "../save/store";
import { serveClock, isClockMessage, type FromClock } from "./clock";
import { holdDemandBars } from "./held-demand";
import { PUMP_INTERVAL_MS, SimHost } from "./host";
import { HostJobs, type FromJobWorker, type JobPort } from "./jobs";
import { LOCAL_PLAYER_ID } from "./player";
import { bufferUntilListening, isSimMessage, portTransport, type MessagePortLike } from "./transport";

const port = self as unknown as MessagePortLike;
// The page asks for a snapshot as soon as it starts, before the save has
// loaded. Hold its messages until the host and saver are listening.
const simTransport = bufferUntilListening(portTransport(port, isSimMessage));
const saveTransport = bufferUntilListening(portTransport<FromSaver, unknown>(port, isSaveMessage));
// A test can hold the clock before the city has loaded, so it holds from the first step.
const clockTransport = bufferUntilListening(portTransport<FromClock, unknown>(port, isClockMessage));

/** What the page put in this worker's name. */
const asked = startFromWorkerName(self.name);
// Before the city loads, so the bars are held from its first step.
if (asked.heldDemand !== null) holdDemandBars(asked.heldDemand);

/**
 * The city file the page fetched from its `?load=` address, when the page
 * named this worker to wait for one. Listened for before anything else, so
 * it cannot arrive unheard.
 */
const loadFile: Promise<LoadFileMessage> | null = asked.loadsFile
  ? new Promise((resolve) => {
      const listener = (event: MessageEvent): void => {
        const file = parseLoadFile(event.data);
        if (!file) return;
        port.removeEventListener("message", listener);
        resolve(file);
      };
      port.addEventListener("message", listener);
    })
  : null;

/**
 * The job worker (job-worker.ts, M5-11), started beside this one, or null
 * where this browser cannot start a worker from a worker. Jobs then run
 * inline, and do until it says it is ready (jobs.ts).
 */
function startJobWorker(): JobPort | null {
  if (typeof Worker === "undefined") return null;
  let worker: Worker;
  try {
    worker = new Worker(new URL("./job-worker.ts", import.meta.url), { type: "module", name: "city-council jobs" });
  } catch {
    return null;
  }
  return {
    post: (message, transfer) => worker.postMessage(message, transfer),
    onMessage: (handler) => worker.addEventListener("message", (event: MessageEvent<FromJobWorker>) => handler(event.data)),
    onError: (handler) => {
      worker.addEventListener("error", (event) => handler(event.message || "the job worker stopped"));
      worker.addEventListener("messageerror", () => handler("a message from the job worker could not be read"));
    },
  };
}

async function start(): Promise<void> {
  let store: CityStore | null = null;
  let storeError: string | undefined;
  let city: OpenedCity;
  const opening = (seed: number, saved: boolean): void => saveTransport.send({ channel: SAVES_CHANNEL, type: "opening", seed, saved, requestId: null });
  // Each step before the save is decoded, so an e2e load that stalls says where (#450).
  const reading = (step: string): void => saveTransport.send({ channel: SAVES_CHANNEL, type: "reading", step, requestId: null });
  reading("worker started");
  try {
    store = await CityStore.open();
    reading("store opened");
    if (loadFile) {
      const file = await loadFile;
      reading(`file received, ${file.bytes ? `${file.bytes.byteLength} bytes` : "no bytes"}`);
      city = await openLoadedFile(store, file, Date.now(), undefined, asked.cityId, opening);
    } else {
      city = await openLatestCity(store, undefined, asked.cityId, opening);
    }
    reading(`opened from ${city.from}`);
  } catch (error) {
    storeError = `saved cities could not be opened (${error instanceof Error ? error.message : String(error)})`;
    city = newCityFallback(`Saved cities could not be opened, so a new city was started. ${storeError}.`, undefined, opening);
  }

  // A test can have a new city start with every milestone credited (M4-12), so it zones densities 2 and 3 at once.
  if (asked.milestones && city.from === "new city") creditMilestones(city.state);

  // One tab per city: without the lock this worker hosts nothing, and the
  // page offers a different city. The sim transport then stays unanswered.
  const mine = await claimCity(city.id, navigator.locks);
  reading(mine ? "lock held" : "lock held by another tab");
  // The host prepares the derived data too; done here first, each part is
  // named to the page as it starts, for the loading screen (#327), and the
  // host's own call then finds it all built.
  if (mine) prepareDerived(city.state, (stage) => saveTransport.send({ channel: SAVES_CHANNEL, type: "loading", stage, requestId: null }));
  const now = (): number => performance.now();
  const host = mine ? new SimHost(city.state, simTransport, now, city.pagedLog, LOCAL_PLAYER_ID, new HostJobs(startJobWorker(), now)) : null;
  const saver = new Saver({
    store,
    ...(storeError === undefined ? {} : { storeError }),
    host,
    elsewhere: { seed: city.state.seed, tick: city.state.tick },
    transport: saveTransport,
    creditNewCities: asked.milestones,
    city: { id: city.id, name: city.name },
    logPagesStored: city.logPagesStored,
    loadedFrom: city.from,
    problem: city.problem,
    notice: city.notice ?? null,
    wallClock: () => Date.now(),
  });
  // Before the pump starts, so a hold sent as the page started is in place for the first step.
  serveClock(host, clockTransport);
  if (host) {
    setInterval(() => host.pump(), PUMP_INTERVAL_MS);
    // Off only under the test switch (issue #226): the page still saves on request.
    // None while the tab is hidden: the clock steps nothing then, and the page saved the city as it hid.
    if (asked.autosave) setInterval(() => void (host.isHidden ? undefined : saver.save("autosave")), AUTOSAVE_INTERVAL_MS);
  }
  await saver.start();
}

// Thrown again outside the promise, so the page hears of it as the worker's
// error event and takes its loading screen down (#327).
start().catch((error: unknown) => {
  setTimeout(() => {
    throw error;
  }, 0);
});
