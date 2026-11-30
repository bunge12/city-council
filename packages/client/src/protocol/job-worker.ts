// The job worker's entry (M5-11): a Web Worker the sim worker starts beside
// itself, which runs the background jobs' work (jobs.ts). It belongs to the
// sim worker, not the page: the sim worker is what starts jobs and takes
// their outputs, so the input and the output each cross one port, moved,
// and the page never relays either. Chromium, Firefox and Safari all let a
// worker start a worker.
import { serveJobs, type JobWorkerPort } from "./jobs";

const scope = self as unknown as {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
};
const port: JobWorkerPort = {
  post: (message, transfer) => scope.postMessage(message, transfer),
  onMessage: (handler) => scope.addEventListener("message", (event) => handler(event.data)),
};
serveJobs(port, () => performance.now());
