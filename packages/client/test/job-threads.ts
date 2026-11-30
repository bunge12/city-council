// Starting the job worker in a Node worker thread (job-thread.ts, M5-11),
// for the soak and the tests.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { build } from "vite";
import type { FromJobWorker, JobPort } from "../src/protocol/jobs";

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

/** A job worker in a worker thread of its own, from the bundle at `file`, and the host's port to it. */
export function startJobThread(file: string): { port: JobPort; stop(): Promise<number> } {
  const worker = new Worker(file);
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
