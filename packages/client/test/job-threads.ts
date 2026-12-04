// Starting the job worker in a Node worker thread (job-thread.ts, M5-11),
// for the soak and the tests.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { MessageChannel, Worker, receiveMessageOnPort } from "node:worker_threads";
import { build } from "vite";
import type { JobData, JobRunner } from "@city-council/sim";
import { jobBuffers, ownBuffers, type FromJobWorker, type JobPort, type RunJobMessage } from "../src/protocol/jobs";

/**
 * job-thread.ts bundled for Node, so a worker thread can run it: it imports
 * the sim and the client from their TypeScript sources, which Node cannot
 * load on its own. Resolves with the bundle's path.
 */
export async function bundleJobThread(): Promise<string> {
  const outDir = mkdtempSync(join(tmpdir(), "job-thread-"));
  await build({
    configFile: false,
    logLevel: "silent",
    build: {
      ssr: fileURLToPath(new URL("./job-thread.ts", import.meta.url)),
      outDir,
      emptyOutDir: true,
      minify: false,
      rollupOptions: { output: { format: "es", entryFileNames: "job-thread.mjs" } },
    },
    ssr: { noExternal: true },
  });
  return join(outDir, "job-thread.mjs");
}

/** A job worker in a worker thread of its own, from the bundle at `file`, with `helpers` helper threads of its own (#569), and the host's port to it. */
export function startJobThread(file: string, helpers = 0): { port: JobPort; stop(): Promise<number> } {
  const worker = new Worker(file, { workerData: { helpers } });
  return {
    port: {
      post: (message, transfer) => worker.postMessage(message, transfer),
      onMessage: (handler) => void worker.on("message", (message: FromJobWorker) => handler(message)),
      onError: (handler) => {
        worker.on("error", (error) => handler(error.message));
        worker.on("exit", (code) => handler(`the job worker exited with code ${code}`));
      },
    },
    stop: () => worker.terminate(),
  };
}

/** How long a synchronous wait for the job worker sleeps between looks at its port, milliseconds. */
const LOOK_MS = 1;
/** How long it waits for one answer before it gives up: a worker that died sends none, and an error event cannot arrive while the loop holds the thread. */
const GIVE_UP_MS = 120_000;

/**
 * A job worker in a worker thread of its own, from the bundle at `file`,
 * behind a `JobRunner` that a synchronous loop can use, as `replayFrom`'s
 * is (#478). `start` posts the job's input, moved, and returns at once, so
 * the work runs while the loop steps on; `take` blocks until the job's
 * output is in, reading the worker's port directly. It waits for the
 * worker to say it is ready before it returns.
 */
export function startSyncJobThread(file: string, helpers = 0): { runner: JobRunner; worked: ReadonlyMap<number, number>; stop(): Promise<number> } {
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(file, { workerData: { port: port2, helpers }, transferList: [port2] });
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  const outputs = new Map<number, JobData>();
  /** How long each job took in the worker, its own clock from the input's arrival to the output's post, by id. */
  const worked = new Map<number, number>();
  let ready = false;
  /** Reads what the worker has sent until `until` holds, sleeping between looks. */
  const waitFor = (until: () => boolean, what: string): void => {
    const deadline = performance.now() + GIVE_UP_MS;
    for (;;) {
      for (let m = receiveMessageOnPort(port1); m; m = receiveMessageOnPort(port1)) {
        const message = m.message as FromJobWorker;
        if (message.type === "done") {
          outputs.set(message.id, message.output);
          worked.set(message.id, message.ms);
        }
        else if (message.type === "failed") throw new Error(`job ${message.id} failed in the job worker: ${message.error}`);
        else ready = true;
      }
      if (until()) return;
      if (performance.now() > deadline) throw new Error(`the job worker sent nothing for ${GIVE_UP_MS / 1000} s while waiting for ${what}`);
      Atomics.wait(sleep, 0, 0, LOOK_MS);
    }
  };
  waitFor(() => ready, "it to start");
  return {
    runner: {
      start: (job, input) => {
        const own = ownBuffers(input);
        const message: RunJobMessage = { type: "run", id: job.id, kind: job.kind, input: own };
        port1.postMessage(message, jobBuffers(own));
      },
      take: (job) => {
        waitFor(() => outputs.has(job.id), `job ${job.id} (${job.kind})`);
        const output = outputs.get(job.id) as JobData;
        outputs.delete(job.id);
        return output;
      },
    },
    worked,
    stop: () => {
      port1.close();
      return worker.terminate();
    },
  };
}

/**
 * A job worker in a worker thread of its own, behind a `JobPort` for the
 * host's `HostJobs`, whose messages reach the host only when `pump` or
 * `waitUntil` is called, so a synchronous loop of `SimHost.advance` decides
 * where the worker's answers land: between its ticks, as the page's event
 * loop delivers them between its steps. It waits for the worker to say it
 * is ready before it returns.
 */
export function startPumpedJobThread(file: string, helpers = 0): { port: JobPort; pump(): void; waitUntil(until: () => boolean, what: string): void; stop(): Promise<number> } {
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(file, { workerData: { port: port2, helpers }, transferList: [port2] });
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  let handler: ((message: FromJobWorker) => void) | null = null;
  /** Messages that came before the host listened, the worker's ready among them. */
  const early: FromJobWorker[] = [];
  let ready = false;
  const pump = (): void => {
    for (let m = receiveMessageOnPort(port1); m; m = receiveMessageOnPort(port1)) {
      const message = m.message as FromJobWorker;
      if (message.type === "ready") ready = true;
      if (handler) handler(message);
      else early.push(message);
    }
  };
  const waitUntil = (until: () => boolean, what: string): void => {
    const deadline = performance.now() + GIVE_UP_MS;
    for (;;) {
      pump();
      if (until()) return;
      if (performance.now() > deadline) throw new Error(`the job worker sent nothing for ${GIVE_UP_MS / 1000} s while waiting for ${what}`);
      Atomics.wait(sleep, 0, 0, LOOK_MS);
    }
  };
  waitUntil(() => ready, "it to start");
  return {
    port: {
      post: (message, transfer) => port1.postMessage(message, transfer),
      onMessage: (h) => {
        handler = h;
        for (const message of early.splice(0)) h(message);
      },
    },
    pump,
    waitUntil,
    stop: () => {
      port1.close();
      return worker.terminate();
    },
  };
}
