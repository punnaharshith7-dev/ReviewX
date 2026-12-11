/**
 * Depth Swarm — the idle motion, twice: as GLSL for the points and as
 * TypeScript for the few points the trackers follow on the CPU. The two
 * MUST stay the same maths, or the brackets slide off their points.
 *
 *   rnd(n)        an integer hash → 0‥1 (per point: n = id·3, id·3+1, id·3+2)
 *   restOffset    drift (three slow sines through the cloud) + the loose
 *                 cloud the Gather knob lets go (a scatter, and a tail that
 *                 streams off to the right). `focus` (Sharpness × how
 *                 settled the cloud is, 0‥1) calms it so the picture reads:
 *                 the drift drops to 40 % and loses its per-point phase
 *                 (neighbours sway together — a breathing surface, not
 *                 pinholes between points that wander apart), and the
 *                 scatter and the tail are held to the share of points
 *                 Gather lets go (`heldBy`: the 1 − gather with the highest
 *                 r.x, a quarter of it at full focus) instead of nudging
 *                 every point a little (the tail alone threw ~30 % of the
 *                 points tens of px off their spot at the default Gather).
 */

export const MOTION_GLSL = /* glsl */ `
float rnd(uint x) {
  x ^= x >> 16u;
  x *= 0x7feb352du;
  x ^= x >> 15u;
  x *= 0x846ca68bu;
  x ^= x >> 16u;
  return float(x) / 4294967295.0;
}

// 1 for the points that stay on the picture when focused, 0 for the share
// (highest r.x) that Gather lets go: 1 − gather, a quarter of it at full focus.
float heldBy(float rx, float gather, float focus) {
  float lw = max((1.0 - gather) * (1.0 - 0.75 * focus), 0.002);
  return 1.0 - smoothstep(1.0 - lw, 1.0 - lw * 0.5, rx);
}

vec3 restOffset(vec3 p, float t, vec3 r, float drift, float gather, float focus) {
  float ph = 1.0 - focus;
  vec3 d = vec3(
    sin(p.y * 3.1 + t * 0.71 + r.x * 6.2832 * ph),
    sin(p.x * 2.7 - t * 0.63 + r.y * 4.17 * ph),
    sin((p.x + p.y) * 2.3 + t * 0.52 + r.z * 5.03 * ph)
  ) * (0.045 * drift * (1.0 - 0.6 * focus));
  float loose = 1.0 - gather;
  float hold = focus * heldBy(r.x, gather, focus);
  vec3 scatter = (r - 0.5) * (0.9 * r.x * r.x * loose * (1.0 - hold));
  float tail = pow(r.y, 6.0) * loose * (1.0 - hold) * 2.2 * fract(r.z + t * 0.035);
  return d + scatter + vec3(tail, tail * 0.12 * (r.x - 0.5), 0.0);
}
`;

/** {@link MOTION_GLSL} `rnd`, bit for bit (uint32 maths via Math.imul). */
export const rnd = (n: number): number => {
  let x = n >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967295;
};

const fract = (v: number) => v - Math.floor(v);

/** GLSL `smoothstep` (edge0 < edge1). */
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** {@link MOTION_GLSL} `heldBy`. */
export const heldBy = (rx: number, gather: number, focus: number): number => {
  const lw = Math.max((1 - gather) * (1 - 0.75 * focus), 0.002);
  return 1 - smoothstep(1 - lw, 1 - lw * 0.5, rx);
};

/** {@link MOTION_GLSL} `restOffset` for point `id` at `(x, y, z)`; writes into `out`. */
export const restOffset = (
  x: number,
  y: number,
  id: number,
  t: number,
  drift: number,
  gather: number,
  focus: number,
  out: Float32Array,
): void => {
  const rx = rnd(id * 3);
  const ry = rnd(id * 3 + 1);
  const rz = rnd(id * 3 + 2);
  const k = 0.045 * drift * (1 - 0.6 * focus);
  const ph = 1 - focus;
  const loose = 1 - gather;
  const hold = focus * heldBy(rx, gather, focus);
  const s = 0.9 * rx * rx * loose * (1 - hold);
  const tail = Math.pow(ry, 6) * loose * (1 - hold) * 2.2 * fract(rz + t * 0.035);
  out[0] = Math.sin(y * 3.1 + t * 0.71 + rx * 6.2832 * ph) * k + (rx - 0.5) * s + tail;
  out[1] = Math.sin(x * 2.7 - t * 0.63 + ry * 4.17 * ph) * k + (ry - 0.5) * s + tail * 0.12 * (rx - 0.5);
  out[2] = Math.sin((x + y) * 2.3 + t * 0.52 + rz * 5.03 * ph) * k + (rz - 0.5) * s;
};
