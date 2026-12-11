/**
 * Depth Swarm — the main-thread side of the depth worker. Starts the worker
 * on the first request (so the runtime and the model load only when a
 * picture asks for model depth), resolves one promise per picture and
 * reports the model download. Any failure — no Worker, the download, the
 * runtime — rejects, and the engine keeps the brightness depth.
 */

import type { DepthMap, PixelImage } from "./types";

export interface DepthWorkerRequest {
  id: number;
  /** The picture at the model's input size (`modelInputSize`). */
  image: PixelImage;
}

export type DepthWorkerResponse =
  | { type: "progress"; loaded: number; total: number }
  | { type: "result"; id: number; depth: DepthMap }
  | { type: "error"; id: number; message: string };

interface Pending {
  resolve: (map: DepthMap) => void;
  reject: (err: Error) => void;
}

export class DepthEstimator {
  private worker: Worker | null = null;
  private broken = false;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  /** Download progress 0‥1 (1 once the model is in). */
  onProgress: ((loaded: number, total: number) => void) | null = null;

  estimate(image: PixelImage): Promise<DepthMap> {
    const worker = this.ensureWorker();
    if (!worker) return Promise.reject(new Error("The depth worker isn't available."));
    const id = this.nextId++;
    return new Promise<DepthMap>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const req: DepthWorkerRequest = { id, image };
      worker.postMessage(req);
    });
  }

  destroy(): void {
    this.worker?.terminate();
    this.worker = null;
    this.failAll("destroyed");
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (this.broken || typeof Worker === "undefined") return null;
    try {
      const worker = new Worker(new URL("./depth.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (e: MessageEvent<DepthWorkerResponse>) => this.onMessage(e.data);
      worker.onerror = () => {
        this.broken = true;
        worker.terminate();
        if (this.worker === worker) this.worker = null;
        this.failAll("The depth worker failed to start.");
      };
      this.worker = worker;
      return worker;
    } catch {
      this.broken = true;
      return null;
    }
  }

  private onMessage(msg: DepthWorkerResponse): void {
    if (msg.type === "progress") {
      this.onProgress?.(msg.loaded, msg.total);
      return;
    }
    const job = this.pending.get(msg.id);
    if (!job) return;
    this.pending.delete(msg.id);
    if (msg.type === "result") job.resolve(msg.depth);
    else job.reject(new Error(msg.message));
  }

  private failAll(message: string): void {
    for (const job of this.pending.values()) job.reject(new Error(message));
    this.pending.clear();
  }
}
