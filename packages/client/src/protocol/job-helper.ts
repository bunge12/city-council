// A job helper's entry (#569): a Web Worker the job worker starts beside
// itself, which runs the parts of a job the job worker hands it
// (`serveShares` in jobs.ts) and posts their output back, moved.
import { serveShares, type JobShareWorkerPort } from "./jobs";

const scope = self as unknown as {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
};
const port: JobShareWorkerPort = {
  post: (message, transfer) => scope.postMessage(message, transfer),
  onMessage: (handler) => scope.addEventListener("message", (event) => handler(event.data)),
};
serveShares(port);
