/**
 * Depth Swarm — depth maps (pure; runs in the worker and on the main thread).
 *
 * The model is a small monocular depth network in ONNX form, int8-quantised
 * (27.3 MB), fetched from Hugging Face and pinned to one commit. It predicts
 * relative inverse depth (bigger = nearer) for an RGB image whose sides are multiples of 14, normalised with the
 * ImageNet mean / std. `lumaDepth` is the no-model fallback: blurred
 * brightness over a soft dome, so a picture still reads in relief offline.
 */

import type { DepthMap, PixelImage } from "./types";

/** The pinned model: Hugging Face repo, commit, file and size. */
export const DEPTH_MODEL = {
  repo: "onnx-community/depth-anything-v2-small",
  revision: "4472b7362082ad9968fee890ca0f1e5aca36b93d",
  file: "onnx/model_quantized.onnx",
  bytes: 27_258_801,
} as const;

export const DEPTH_MODEL_URL = `https://huggingface.co/${DEPTH_MODEL.repo}/resolve/${DEPTH_MODEL.revision}/${DEPTH_MODEL.file}`;

/** The long side the model sees (a multiple of 14; trained at 518 — 392 is
 *  ~2× faster on WASM and still crisp at 131k points). */
export const MODEL_LONG_SIDE = 392;
const PATCH = 14;

const MEAN = [0.485, 0.456, 0.406] as const;
const STD = [0.229, 0.224, 0.225] as const;

/** The model's input size for a `width × height` source: aspect kept, both
 *  sides multiples of 14, the long side {@link MODEL_LONG_SIDE}. */
export const modelInputSize = (width: number, height: number): { width: number; height: number } => {
  const k = MODEL_LONG_SIDE / Math.max(width, height);
  const snap = (v: number) => Math.max(PATCH, Math.round((v * k) / PATCH) * PATCH);
  return { width: snap(width), height: snap(height) };
};

/** RGBA pixels → the model's `pixel_values` (1 × 3 × H × W, planar, normalised). */
export const toModelInput = (img: PixelImage): Float32Array => {
  const n = img.width * img.height;
  const out = new Float32Array(3 * n);
  const d = img.data;
  for (let i = 0; i < n; i++) {
    const a = d[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) {
      // Transparent pixels sit on black.
      out[c * n + i] = ((d[i * 4 + c] / 255) * a - MEAN[c]) / STD[c];
    }
  }
  return out;
};

/** Stretch `data` in place so its 1st‥99th percentiles span 0‥1 (clamped). */
export const normalise = (data: Float32Array, mask?: Uint8Array): void => {
  const step = Math.max(1, Math.floor(data.length / 20000));
  const sample: number[] = [];
  for (let i = 0; i < data.length; i += step) {
    if (!mask || mask[i]) sample.push(data[i]);
  }
  if (sample.length < 2) {
    data.fill(0.5);
    return;
  }
  sample.sort((a, b) => a - b);
  const lo = sample[Math.floor(sample.length * 0.01)];
  const hi = sample[Math.floor(sample.length * 0.99)];
  const span = hi - lo > 1e-6 ? hi - lo : 1;
  for (let i = 0; i < data.length; i++) {
    const v = (data[i] - lo) / span;
    data[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
};

/** The model's raw output (relative inverse depth) → a 0‥1 map, 1 = nearest. */
export const fromModelOutput = (raw: Float32Array, width: number, height: number): DepthMap => {
  const data = new Float32Array(raw);
  normalise(data);
  return { width, height, data };
};

const boxBlur = (src: Float32Array, w: number, h: number, r: number): Float32Array => {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      let c = 0;
      for (let k = -r; k <= r; k++) {
        const xx = x + k;
        if (xx < 0 || xx >= w) continue;
        s += src[y * w + xx];
        c++;
      }
      tmp[y * w + x] = s / c;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      let c = 0;
      for (let k = -r; k <= r; k++) {
        const yy = y + k;
        if (yy < 0 || yy >= h) continue;
        s += tmp[yy * w + x];
        c++;
      }
      out[y * w + x] = s / c;
    }
  }
  return out;
};

/**
 * The no-model depth: brightness (blurred twice, so texture does not turn
 * into spikes) blended 65 / 35 with a soft dome centred on the frame, then
 * normalised. Transparent pixels sink to the back.
 */
export const lumaDepth = (img: PixelImage): DepthMap => {
  const { width: w, height: h, data: d } = img;
  const lum = new Float32Array(w * h);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = d[i * 4 + 3] / 255;
    lum[i] = ((0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2]) / 255) * a;
    mask[i] = a > 0.5 ? 1 : 0;
  }
  const r = Math.max(1, Math.round(Math.max(w, h) / 90));
  const blurred = boxBlur(boxBlur(lum, w, h, r), w, h, r);
  normalise(blurred, mask);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const dx = (x / (w - 1)) * 2 - 1;
      const dy = (y / (h - 1)) * 2 - 1;
      const dome = Math.max(0, 1 - (dx * dx + dy * dy) * 0.5);
      out[i] = mask[i] ? 0.65 * blurred[i] + 0.35 * dome : 0;
    }
  }
  normalise(out, mask);
  return { width: w, height: h, data: out };
};

/** Bilinear sample of a depth map at `u, v` in 0‥1 (v down). */
export const sampleDepth = (map: DepthMap, u: number, v: number): number => {
  const x = Math.min(map.width - 1, Math.max(0, u * (map.width - 1)));
  const y = Math.min(map.height - 1, Math.max(0, v * (map.height - 1)));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(map.width - 1, x0 + 1);
  const y1 = Math.min(map.height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const d = map.data;
  const w = map.width;
  const top = d[y0 * w + x0] * (1 - fx) + d[y0 * w + x1] * fx;
  const bottom = d[y1 * w + x0] * (1 - fx) + d[y1 * w + x1] * fx;
  return top * (1 - fy) + bottom * fy;
};
