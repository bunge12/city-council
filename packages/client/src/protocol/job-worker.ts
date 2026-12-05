// The job worker's entry (M5-11): a Web Worker the sim worker starts beside
// itself, which runs the background jobs' work (jobs.ts). It belongs to the
// sim worker, not the page: the sim worker is what starts jobs and takes
// their outputs, so the input and the output each cross one port, moved,
// and the page never relays either. Chromium, Firefox and Safari all let a
// worker start a worker.
//
// It starts its own helpers (job-helper.ts, #569), one for each core past
// the page's, the sim worker's and its own, up to three, for a job whose
// work splits into parts. A helper that cannot start is left out, and one
// that stops later is dropped and its parts run here (`serveJobs`).
import { jobHelperCount, serveJobs, type FromJobHelper, type JobHelperPort, type JobWorkerPort } from "./jobs";

const scope = self as unknown as {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
};
const port: JobWorkerPort = {
  post: (message, transfer) => scope.postMessage(message, transfer),
  onMessage: (handler) => scope.addEventListener("message", (event) => handler(event.data)),
};

function startHelper(n: number): JobHelperPort | null {
  let worker: Worker;
  try {
    worker = new Worker(new URL("./job-helper.ts", import.meta.url), { type: "module", name: `city-council job helper ${n}` });
  } catch {
    return null;
  }
  return {
    post: (message, transfer) => worker.postMessage(message, transfer),
    onMessage: (handler) => worker.addEventListener("message", (event: MessageEvent<FromJobHelper>) => handler(event.data)),
    onError: (handler) => {
      worker.addEventListener("error", (event) => handler(event.message || "the job helper stopped"));
      worker.addEventListener("messageerror", () => handler("a message from the job helper could not be read"));
    },
  };
}

const helpers: JobHelperPort[] = [];
if (typeof Worker !== "undefined") {
  for (let n = 0; n < jobHelperCount(navigator.hardwareConcurrency || 1); n++) {
    const helper = startHelper(n);
    if (helper) helpers.push(helper);
  }
}
serveJobs(port, () => performance.now(), helpers);
