// The job worker in a Node worker thread (M5-11): what the soak and the
// tests run the background jobs' work in, as the page runs it in a Web
// Worker (job-worker.ts). The same `serveJobs`, over a worker thread's port,
// or over a port it was handed (`startSyncJobThread`, #478), which its host
// can read without waiting for its own event loop.
//
// With `helpers` in its worker data it starts that many helper threads of
// this same file (#569), each serving `serveShares` as job-helper.ts does in
// the page, and hands them to `serveJobs`.
import { parentPort, workerData, Worker, type MessagePort } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { serveJobs, serveShares, type FromJobHelper, type JobHelperPort } from "../src/protocol/jobs";

const data = (workerData ?? {}) as { port?: MessagePort; helpers?: number; helper?: boolean };
const port = data.port ?? parentPort;
if (!port) throw new Error("job-thread.ts runs as a worker thread");
if (data.helper) {
  serveShares({ post: (message, transfer) => port.postMessage(message, transfer), onMessage: (handler) => port.on("message", handler) });
} else {
  const helpers: JobHelperPort[] = [];
  for (let n = 0; n < (data.helpers ?? 0); n++) {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { helper: true } });
    // A helper never keeps the process alive on its own: the job worker's own thread does.
    worker.unref();
    helpers.push({
      post: (message, transfer) => worker.postMessage(message, transfer),
      onMessage: (handler) => void worker.on("message", (message: FromJobHelper) => handler(message)),
      onError: (handler) => {
        worker.on("error", (error) => handler(error.message));
        worker.on("exit", (code) => handler(`the job helper exited with code ${code}`));
      },
    });
  }
  serveJobs({ post: (message, transfer) => port.postMessage(message, transfer), onMessage: (handler) => port.on("message", handler) }, () => performance.now(), helpers);
}
