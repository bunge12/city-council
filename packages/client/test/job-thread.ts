// The job worker in a Node worker thread (M5-11): what the soak and the
// tests run the background jobs' work in, as the page runs it in a Web
// Worker (job-worker.ts). The same `serveJobs`, over a worker thread's port,
// or over a port it was handed (`startSyncJobThread`, #478), which its host
// can read without waiting for its own event loop.
import { parentPort, workerData, type MessagePort } from "node:worker_threads";
import { performance } from "node:perf_hooks";
import { serveJobs } from "../src/protocol/jobs";

const port = (workerData as { port?: MessagePort } | null)?.port ?? parentPort;
if (!port) throw new Error("job-thread.ts runs as a worker thread");
serveJobs({ post: (message, transfer) => port.postMessage(message, transfer), onMessage: (handler) => port.on("message", handler) }, () => performance.now());
