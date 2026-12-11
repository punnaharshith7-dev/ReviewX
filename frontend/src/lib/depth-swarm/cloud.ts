/**
 * Depth Swarm — one picture as a point cloud (pure).
 *
 * The picture is cut into a grid of about `count` cells; a seeded shuffle
 * picks the cells and each point lands at a jittered spot near its cell's
 * centre (± `JITTER` / 2 of a cell: a stipple with no grid lines, but no
 * clumps or holes either, so the settled cloud tiles the picture), takes the
 * cell's AVERAGE colour (a box filter — one pixel per point read as colour
 * noise) and its depth from the map.
 *
 * Depth edges are where a cloud tears when the camera turns, so the map is
 * read in two ways first ({@link analyseDepth}):
 *
 *   snap      a point on a steep edge (the map ramps over a few pixels
 *             where the picture steps) takes the nearer or the farther
 *             side, whichever it is closer to — no curtain of "flying"
 *             points smeared between a subject and its backdrop.
 *   backfill  the backdrop the subject hides has no data, so turning the
 *             camera opened a dark crescent beside it. Within reach of a
 *             near edge, the map's farthest depth and the backdrop's colour
 *             are carried in under the subject (push-pull inpainting at a
 *             low resolution) and a share of the points (≤ `BACKFILL_MAX`)
 *             is spent there, at that depth, in that colour. They are drawn
 *             only once the cloud has landed (the shader's focus) and
 *             always behind the surface in front of them, so all they ever
 *             show is backdrop where the subject has moved aside.
 *
 * A backfill point is flagged in its colour's alpha: a point's alpha byte
 * is 128‥255 for the picture (its own alpha, halved) and 0‥127 for the
 * backfill (the shader decodes it — `decodeAlpha`).
 *
 * The order is shuffled, so the first k points are an even subset of the
 * picture (density = draw fewer), and point i of one picture sits somewhere
 * unrelated in the next — the swarm crosses the frame.
 *
 * World space: the picture's long side spans −1‥1, y up; `z` is the depth
 * − 0.5 (the shader scales it by the Depth knob).
 */

import type { DepthMap, PixelImage } from "./types";

export interface PointCloud {
  count: number;
  /** Half extents of the picture in world units (long side = 1). */
  halfW: number;
  halfH: number;
  /** World size of one grid cell (the point pitch when every point is drawn). */
  cell: number;
  /** x, y, z per point. */
  positions: Float32Array;
  /** r, g, b, a per point (0‥255; a ≥ 128 the picture, < 128 the backfill). */
  colors: Uint8Array;
  /** How many points went to the backfill (pass it back to `buildCloud` to
   *  get a cloud of the same layout — see there). */
  back: number;
}

/** Mulberry32 — a tiny seeded PRNG. */
export const mulberry32 = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** How far a point may wander from its cell's centre, in cells. */
const JITTER = 0.45;
/** A depth step (0‥1) across ~1 % of the picture that counts as an edge, not a slope. */
const EDGE_JUMP = 0.08;
/** How much nearer than the farthest depth around it a pixel must be to hide
 *  backdrop (the backfill there grows to full weight over the next 0.2). */
const FILL_JUMP = 0.06;
/** Reach of the backfill under a near edge, as a share of the picture's long side. */
const FILL_REACH = 0.3;
/** The most of the cloud the backfill may take. */
const BACKFILL_MAX = 0.22;
/** The long side of the grid the backfill is worked out on. */
const FILL_GRID = 64;

/** Separable min (or max) over a (2r+1)² square. */
const rangeFilter = (src: Float32Array, w: number, h: number, r: number, max: boolean): Float32Array => {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = src[y * w + x];
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) {
        const v = src[y * w + k];
        if (max ? v > m : v < m) m = v;
      }
      tmp[y * w + x] = m;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = tmp[y * w + x];
      for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) {
        const v = tmp[k * w + x];
        if (max ? v > m : v < m) m = v;
      }
      out[y * w + x] = m;
    }
  }
  return out;
};

/** Min and max over a (2r+1)² square in one sweep (separable). */
const minMaxFilter = (src: Float32Array, w: number, h: number, r: number): [Float32Array, Float32Array] => {
  const tLo = new Float32Array(src.length);
  const tHi = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let lo = src[row + x];
      let hi = lo;
      const k1 = Math.min(w - 1, x + r);
      for (let k = Math.max(0, x - r); k <= k1; k++) {
        const v = src[row + k];
        if (v < lo) lo = v;
        else if (v > hi) hi = v;
      }
      tLo[row + x] = lo;
      tHi[row + x] = hi;
    }
  }
  const lo = new Float32Array(src.length);
  const hi = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    const k0 = Math.max(0, y - r);
    const k1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      let a = tLo[y * w + x];
      let b = tHi[y * w + x];
      for (let k = k0; k <= k1; k++) {
        const vl = tLo[k * w + x];
        const vh = tHi[k * w + x];
        if (vl < a) a = vl;
        if (vh > b) b = vh;
      }
      lo[y * w + x] = a;
      hi[y * w + x] = b;
    }
  }
  return [lo, hi];
};

/** Push-pull: fill the cells with weight 0 from the weighted ones around
 *  them (a smooth membrane), `ch` channels per cell, in place. */
const pushPull = (val: Float32Array, wt: Float32Array, w: number, h: number, ch: number): void => {
  if (w <= 1 && h <= 1) return;
  const w2 = Math.max(1, Math.ceil(w / 2));
  const h2 = Math.max(1, Math.ceil(h / 2));
  const v2 = new Float32Array(w2 * h2 * ch);
  const t2 = new Float32Array(w2 * h2);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const j = (y >> 1) * w2 + (x >> 1);
      const k = wt[i];
      if (k <= 0) continue;
      t2[j] += k;
      for (let c = 0; c < ch; c++) v2[j * ch + c] += val[i * ch + c] * k;
    }
  }
  for (let j = 0; j < w2 * h2; j++) {
    if (t2[j] > 0) for (let c = 0; c < ch; c++) v2[j * ch + c] /= t2[j];
    t2[j] = Math.min(1, t2[j]);
  }
  pushPull(v2, t2, w2, h2, ch);
  // Pull: the coarse level read bilinearly (nearest would leave blocks).
  for (let y = 0; y < h; y++) {
    const fy = Math.min(h2 - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(h2 - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const k = wt[i];
      if (k >= 1) continue;
      const fx = Math.min(w2 - 1, Math.max(0, (x + 0.5) / 2 - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(w2 - 1, x0 + 1);
      const tx = fx - x0;
      for (let c = 0; c < ch; c++) {
        const top = v2[(y0 * w2 + x0) * ch + c] * (1 - tx) + v2[(y0 * w2 + x1) * ch + c] * tx;
        const bottom = v2[(y1 * w2 + x0) * ch + c] * (1 - tx) + v2[(y1 * w2 + x1) * ch + c] * tx;
        val[i * ch + c] = val[i * ch + c] * k + (top * (1 - ty) + bottom * ty) * (1 - k);
      }
    }
  }
};

interface DepthAnalysis {
  /** The map's local min / max (a ~1 % square) — the two sides of an edge. */
  lo: Float32Array;
  hi: Float32Array;
  /** The backfill grid (`gw × gh` over the picture). */
  gw: number;
  gh: number;
  /** 0‥1 — how much backdrop the cell hides (0 = none; within reach of an
   *  edge, by how much nearer it is than the farthest depth around it). */
  band: Float32Array;
  /** The backdrop carried in: depth and r, g, b (0‥255) per grid cell. */
  fillDepth: Float32Array;
  fillColour: Float32Array;
}

/** Nearest-pixel read of a full-resolution map at `u, v`. */
const at = (map: Float32Array, w: number, h: number, u: number, v: number): number =>
  map[Math.min(h - 1, Math.max(0, Math.floor(v * h))) * w + Math.min(w - 1, Math.max(0, Math.floor(u * w)))];

/** Bilinear sample of a depth map at `u, v` in 0‥1 (v down). */
const bilinear = (map: Float32Array, w: number, h: number, u: number, v: number): number => {
  const x = Math.min(w - 1, Math.max(0, u * (w - 1)));
  const y = Math.min(h - 1, Math.max(0, v * (h - 1)));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const top = map[y0 * w + x0] * (1 - fx) + map[y0 * w + x1] * fx;
  const bottom = map[y1 * w + x0] * (1 - fx) + map[y1 * w + x1] * fx;
  return top * (1 - fy) + bottom * fy;
};

const analyseDepth = (image: PixelImage, depth: DepthMap): DepthAnalysis => {
  const { width: dw, height: dh, data: d } = depth;
  const er = Math.max(1, Math.round(Math.max(dw, dh) / 160));
  const [lo, hi] = minMaxFilter(d, dw, dh, er);

  // The backfill grid: the depth (cell mean) and the colour (cell mean).
  const k = FILL_GRID / Math.max(image.width, image.height);
  const gw = Math.max(2, Math.round(image.width * k));
  const gh = Math.max(2, Math.round(image.height * k));
  const n = gw * gh;
  const gDepth = new Float32Array(n);
  const gColour = new Float32Array(n * 3);
  const px = image.data;
  const W = image.width;
  const H = image.height;
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const i = gy * gw + gx;
      gDepth[i] = bilinear(d, dw, dh, (gx + 0.5) / gw, (gy + 0.5) / gh);
      const x0 = Math.floor((gx / gw) * W);
      const y0 = Math.floor((gy / gh) * H);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) / gw) * W));
      const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) / gh) * H));
      // Every other pixel each way is plenty for a backdrop's colour.
      let r = 0;
      let g = 0;
      let b = 0;
      let c = 0;
      for (let y = y0; y < y1; y += 2) {
        for (let x = x0; x < x1; x += 2) {
          const p = (y * W + x) * 4;
          r += px[p];
          g += px[p + 1];
          b += px[p + 2];
          c++;
        }
      }
      gColour[i * 3] = r / c;
      gColour[i * 3 + 1] = g / c;
      gColour[i * 3 + 2] = b / c;
    }
  }

  // A cell hides backdrop when something within reach is much farther AND
  // the drop is an edge (a tear), not a long slope.
  const reach = Math.max(2, Math.round(FILL_GRID * FILL_REACH));
  const far = rangeFilter(gDepth, gw, gh, reach, false);
  const [gLo, gHi] = minMaxFilter(gDepth, gw, gh, 1);
  const tear = new Float32Array(n);
  for (let i = 0; i < n; i++) tear[i] = gHi[i] - gLo[i] > EDGE_JUMP * 0.75 ? 1 : 0;
  const nearTear = rangeFilter(tear, gw, gh, reach, true);
  // The backdrop's colour comes only from cells clear of any edge: an
  // edge's cells mix both sides, and a subject's dark rim carried inward
  // would paint a shadow where the backdrop should show.
  const onTear = rangeFilter(tear, gw, gh, 2, true);
  const band = new Float32Array(n);
  const wt = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    band[i] = nearTear[i] > 0.5 ? Math.min(1, Math.max(0, (gDepth[i] - far[i] - FILL_JUMP) / 0.2)) : 0;
    wt[i] = band[i] > 0 || onTear[i] > 0.5 ? 0 : 1;
  }
  const fillDepth = new Float32Array(gDepth);
  const fillColour = new Float32Array(gColour);
  pushPull(fillDepth, new Float32Array(wt), gw, gh, 1);
  pushPull(fillColour, wt, gw, gh, 3);
  return { lo, hi, gw, gh, band, fillDepth, fillColour };
};

export const buildCloud = (
  image: PixelImage,
  depth: DepthMap,
  count: number,
  seed: number,
  /** Spend exactly this many points on the backfill (default: what the map
   *  asks for). The same picture, seed and `back` give the same grid, the
   *  same shuffle and the same interleave, so point i of one cloud is point
   *  i of the other with only its depth (and a snapped edge's colour)
   *  changed — the engine builds the model cloud on the brightness cloud's
   *  layout, and the depth then deepens in place instead of re-shuffling. */
  back?: number,
): PointCloud => {
  const aspect = image.width / image.height;
  const halfW = aspect >= 1 ? 1 : aspect;
  const halfH = aspect >= 1 ? 1 / aspect : 1;
  const rand = mulberry32(seed);
  const a = analyseDepth(image, depth);

  // The backfill's share: its cells' (weighted) share of the picture, capped.
  let bandCells = 0;
  for (let i = 0; i < a.band.length; i++) bandCells += a.band[i];
  const nBack =
    back !== undefined
      ? Math.max(0, Math.min(count - 1, Math.round(back)))
      : Math.min(Math.round(count * BACKFILL_MAX), Math.round((count * bandCells) / a.band.length));
  const nBase = count - nBack;

  const cols = Math.max(1, Math.round(Math.sqrt(nBase * aspect)));
  const rows = Math.max(1, Math.ceil(nBase / cols));
  const cells = cols * rows;

  // Partial Fisher–Yates: the first `nBase` slots are a random subset.
  const order = new Uint32Array(cells);
  for (let i = 0; i < cells; i++) order[i] = i;
  const take = Math.min(nBase, cells);
  for (let i = 0; i < take; i++) {
    const j = i + Math.floor(rand() * (cells - i));
    const t = order[i];
    order[i] = order[j];
    order[j] = t;
  }

  const positions = new Float32Array(count * 3);
  const colors = new Uint8Array(count * 4);
  const px = image.data;
  const W = image.width;
  const H = image.height;
  const { width: dw, height: dh, data: dd } = depth;
  for (let i = 0; i < nBase; i++) {
    const cell = order[i % take];
    const cx = cell % cols;
    const cy = Math.floor(cell / cols);
    const u = (cx + 0.5 + (rand() - 0.5) * JITTER) / cols;
    const v = (cy + 0.5 + (rand() - 0.5) * JITTER) / rows;
    // The cell's pixels (at least one), averaged.
    const x0 = Math.min(W - 1, Math.floor((cx / cols) * W));
    const y0 = Math.min(H - 1, Math.floor((cy / rows) * H));
    const x1 = Math.max(x0 + 1, Math.min(W, Math.ceil(((cx + 1) / cols) * W)));
    const y1 = Math.max(y0 + 1, Math.min(H, Math.ceil(((cy + 1) / rows) * H)));
    let r = 0;
    let g = 0;
    let b = 0;
    let al = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const p = (y * W + x) * 4;
        r += px[p];
        g += px[p + 1];
        b += px[p + 2];
        al += px[p + 3];
      }
    }
    const n = (x1 - x0) * (y1 - y0);
    // Depth, snapped to a side on an edge.
    let z = bilinear(dd, dw, dh, u, v);
    const lo = at(a.lo, dw, dh, u, v);
    const hi = at(a.hi, dw, dh, u, v);
    // A point that joins the far side takes the backdrop's colour (its cell
    // mixes in the subject's rim, which would draw a ring on the backdrop).
    let backdrop = false;
    if (hi - lo > EDGE_JUMP) {
      backdrop = z - lo < hi - z;
      z = backdrop ? lo : hi;
    }
    positions[i * 3] = (u * 2 - 1) * halfW;
    positions[i * 3 + 1] = (1 - v * 2) * halfH;
    positions[i * 3 + 2] = z - 0.5;
    if (backdrop) {
      const gi = Math.min(a.gh - 1, Math.floor(v * a.gh)) * a.gw + Math.min(a.gw - 1, Math.floor(u * a.gw));
      r = a.fillColour[gi * 3] * n;
      g = a.fillColour[gi * 3 + 1] * n;
      b = a.fillColour[gi * 3 + 2] * n;
    }
    colors[i * 4] = Math.round(r / n);
    colors[i * 4 + 1] = Math.round(g / n);
    colors[i * 4 + 2] = Math.round(b / n);
    colors[i * 4 + 3] = 128 + Math.round((al / n) * (127 / 255));
  }

  // The backfill: spread over the band cells by weight (error diffusion), at
  // the carried-in depth and colour.
  if (nBack > 0) {
    // No band at all (a layout borrowed from another map): every slot is a
    // copy of a picture point below.
    const per = bandCells > 0 ? nBack / bandCells : 0;
    let carry = 0;
    let o = nBase;
    for (let i = 0; i < a.band.length && o < count; i++) {
      if (a.band[i] <= 0) continue;
      carry += per * a.band[i];
      const gx = i % a.gw;
      const gy = Math.floor(i / a.gw);
      for (; carry >= 1 && o < count; carry--, o++) {
        const u = (gx + rand()) / a.gw;
        const v = (gy + rand()) / a.gh;
        positions[o * 3] = (u * 2 - 1) * halfW;
        positions[o * 3 + 1] = (1 - v * 2) * halfH;
        positions[o * 3 + 2] = Math.min(a.fillDepth[i], bilinear(dd, dw, dh, u, v)) - 0.5;
        colors[o * 4] = Math.round(a.fillColour[i * 3]);
        colors[o * 4 + 1] = Math.round(a.fillColour[i * 3 + 1]);
        colors[o * 4 + 2] = Math.round(a.fillColour[i * 3 + 2]);
        colors[o * 4 + 3] = 127;
      }
    }
    // Rounding leftovers: copies of a picture point (harmless duplicates).
    for (; o < count; o++) {
      const s = Math.floor(rand() * nBase);
      positions.copyWithin(o * 3, s * 3, s * 3 + 3);
      colors.copyWithin(o * 4, s * 4, s * 4 + 4);
    }
    // Interleave the backfill with the picture (an even merge — the base is
    // shuffled already), so any first k points are an even sample of both.
    const pos = new Float32Array(count * 3);
    const col = new Uint8Array(count * 4);
    let bi = 0;
    let ki = nBase;
    for (let i = 0; i < count; i++) {
      const back = ki < count && Math.floor(((ki - nBase + 0.5) * count) / nBack) <= i;
      const from = back ? ki++ : bi++;
      pos[i * 3] = positions[from * 3];
      pos[i * 3 + 1] = positions[from * 3 + 1];
      pos[i * 3 + 2] = positions[from * 3 + 2];
      col[i * 4] = colors[from * 4];
      col[i * 4 + 1] = colors[from * 4 + 1];
      col[i * 4 + 2] = colors[from * 4 + 2];
      col[i * 4 + 3] = colors[from * 4 + 3];
    }
    return { count, halfW, halfH, cell: (2 * halfW) / cols, positions: pos, colors: col, back: nBack };
  }
  return { count, halfW, halfH, cell: (2 * halfW) / cols, positions, colors, back: 0 };
};
