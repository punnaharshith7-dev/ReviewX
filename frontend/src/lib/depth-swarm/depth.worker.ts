/**
 * Depth Swarm — the depth worker. Loads onnxruntime-web (WASM backend, one
 * thread: the page is not cross-origin isolated) and the pinned Depth
 * Anything V2 Small model once, keeps the bytes in the Cache Storage so a
 * second visit skips the 27 MB download, and turns each picture into a
 * depth map off the main thread.
 */

import * as ort from "onnxruntime-web/wasm";
import { DEPTH_MODEL, DEPTH_MODEL_URL, fromModelOutput, toModelInput } from "./depth";
import type { DepthWorkerRequest, DepthWorkerResponse } from "./estimator";

const CACHE_NAME = "depth-swarm-model-v1";

const post = (msg: DepthWorkerResponse, transfer: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(msg, transfer);

const readModel = async (): Promise<Uint8Array> => {
  let cache: Cache | null = null;
  try {
    cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(DEPTH_MODEL_URL);
    if (hit) {
      const bytes = new Uint8Array(await hit.arrayBuffer());
      post({ type: "progress", loaded: bytes.byteLength, total: bytes.byteLength });
      return bytes;
    }
  } catch {
    cache = null;
  }
  const res = await fetch(DEPTH_MODEL_URL);
  if (!res.ok || !res.body) throw new Error(`model download failed (${res.status})`);
  const total = Number(res.headers.get("content-length")) || DEPTH_MODEL.bytes;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  let lastPost = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    if (loaded - lastPost > 512 * 1024) {
      lastPost = loaded;
      post({ type: "progress", loaded, total });
    }
  }
  const bytes = new Uint8Array(loaded);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  post({ type: "progress", loaded, total: loaded });
  if (cache) {
    try {
      await cache.put(DEPTH_MODEL_URL, new Response(bytes));
    } catch {
      // Storage full or blocked — next visit downloads again.
    }
  }
  return bytes;
};

let session: Promise<ort.InferenceSession> | null = null;
const getSession = () => {
  if (!session) {
    ort.env.wasm.numThreads = 1;
    session = readModel().then((bytes) =>
      ort.InferenceSession.create(bytes, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      }),
    );
    session.catch(() => {
      session = null;
    });
  }
  return session;
};

// One picture at a time, in order.
let queue: Promise<void> = Promise.resolve();

self.onmessage = (e: MessageEvent<DepthWorkerRequest>) => {
  const req = e.data;
  queue = queue.then(async () => {
    try {
      const s = await getSession();
      const { width, height } = req.image;
      const input = new ort.Tensor("float32", toModelInput(req.image), [1, 3, height, width]);
      const out = await s.run({ [s.inputNames[0]]: input });
      const tensor = out[s.outputNames[0]];
      const raw = tensor.data as Float32Array;
      const dims = tensor.dims;
      const oh = dims[dims.length - 2] ?? height;
      const ow = dims[dims.length - 1] ?? width;
      const depth = fromModelOutput(raw, ow, oh);
      input.dispose();
      tensor.dispose();
      post({ type: "result", id: req.id, depth }, [depth.data.buffer]);
    } catch (err) {
      post({ type: "error", id: req.id, message: err instanceof Error ? err.message : String(err) });
    }
  });
};
