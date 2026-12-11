/**
 * Depth Swarm — GLSL ES 3.00 programs.
 *
 * POINTS draws every point in one `drawArrays(POINTS)`. Each point carries
 * two homes — attribute pair A (the picture it leaves) and B (the picture it
 * goes to); `uT` runs the travel between them in the vertex shader:
 *
 *   0 swarm   staggered per point, each flies a bowed path through a swirl
 *   1 melt    A drips down and dissolves, then B rises back up into place
 *   2 settle  the same picture on a new depth map: A and B share one layout
 *             (cloud.ts `back`), so each point only slides in depth — the
 *             relief deepens in place; the few slots that are backfill on
 *             either side swap at the midpoint behind a short fade
 *   3 intro   the first picture flies in out of the depth: every point
 *             starts far behind its spot (smaller, nearer the centre, a
 *             quarter turn round the axis) and comes forward on its own
 *             critically damped spring, the centre first and the rim last
 *             (`uDur` = the travel's seconds, so the spring runs in real time)
 *
 * `uScatterA` swaps A for a random sphere (a swarm from nowhere). Then the idle
 * motion (`restOffset`, see motion.ts), the cursor splash (screen-space push
 * along the cursor's direction, out toward the camera), the scan band and
 * the colour mode. Marks are every 499th point drawn as a "+".
 *
 * `uFocus` (Sharpness × how settled the cloud is; per point × `heldBy`, so
 * the loose share Gather lets go stays glowing dust) is what makes the
 * landed picture read: the idle motion calms (motion.ts), each point grows to cover
 * its cell (`uCellPx` = the point pitch in device px at w = 1, × 2.3 so the
 * dots close up; the disc turns into a squircle, which tiles without
 * pinholes) with a harder edge and full colour, and it stops adding
 * light: every mode blends premultiplied ONE / ONE_MINUS_SRC_ALPHA, and the
 * alpha a point writes is its coverage × `vCover` — 0 is pure additive glow
 * (the flight, Sharpness 0), 1 is an opaque dot that shows the source colour
 * as it is instead of summing neighbours into a white wash. While focused
 * the engine first draws the same points depth-only (`uDepthPass`, each
 * point's core, its depth eased toward the far plane by 1 − focus), then
 * the colour pass tests against it — so the near surface hides the far one
 * (the picture's dark backdrop no longer speckles the subject) and the
 * occlusion fades in with the focus.
 *
 * The backfill (cloud.ts — the backdrop carried in under near edges, flagged
 * in the alpha byte) never writes the pre-pass, tests against it on the same
 * eased depth scale and fades in with the focus, so it only ever shows where
 * the camera turn has moved the subject aside. The cursor splash is a soft
 * lens: see the comment at the splash.
 *
 * FADE paints the background over the scene buffer at a low alpha each
 * frame (the trails), or fully (no trails); COPY puts the buffer on screen.
 */

import { MOTION_GLSL } from "./motion";

export const POINTS_VERT = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec3 aPosA;
layout(location = 1) in vec4 aColA;
layout(location = 2) in vec3 aPosB;
layout(location = 3) in vec4 aColB;

uniform mat4 uViewProj;
uniform float uTime;
uniform float uT;
uniform float uDur;
uniform int uTravel;
uniform float uScatterA;
uniform float uDepth;
uniform float uDrift;
uniform float uGather;
uniform float uPointSize;
uniform vec4 uPointer;
uniform vec2 uPointerLag;
uniform float uSplash;
uniform int uColorMode;
uniform vec3 uLight;
uniform float uLightAmt;
uniform float uScan;
uniform float uMarks;
uniform float uFocus;
uniform float uCellPx;
uniform highp float uDepthPass;

out vec4 vColor;
out float vMark;
out float vCover;
out float vEdge;
out float vFocus;

${MOTION_GLSL}

float decodeAlpha(float a, float back) {
  return clamp(back > 0.5 ? a * (255.0 / 127.0) : (a - 128.0 / 255.0) * (255.0 / 127.0), 0.0, 1.0);
}

void main() {
  uint id = uint(gl_VertexID);
  vec3 r = vec3(rnd(id * 3u), rnd(id * 3u + 1u), rnd(id * 3u + 2u));

  vec3 b = vec3(aPosB.xy, aPosB.z * uDepth);
  vec3 a = vec3(aPosA.xy, aPosA.z * uDepth);
  // Alpha byte: 128‥255 the picture, 0‥127 the backfill (cloud.ts).
  float bkA = step(aColA.a, 0.499);
  float bkB = step(aColB.a, 0.499);
  vec4 colA = vec4(aColA.rgb, decodeAlpha(aColA.a, bkA));
  vec4 colB = vec4(aColB.rgb, decodeAlpha(aColB.a, bkB));
  if (uScatterA > 0.5) {
    vec3 dir = normalize(r * 2.0 - 1.0 + 1e-4);
    a = dir * (0.8 + 2.2 * r.y) + vec3(0.0, 0.0, -0.6);
    colA = vec4(colB.rgb, 0.0);
    bkA = bkB;
  }
  float bk;

  vec3 p;
  vec4 col;
  float t = clamp(uT, 0.0, 1.0);
  if (uTravel == 1) {
    // Melt: the old picture drips away bottom-first, the new one rises.
    if (t < 0.5) {
      float k = clamp(t * 2.8 - (0.25 * (a.y * 0.5 + 0.5) + r.x * 0.15), 0.0, 1.0);
      p = a;
      p.y -= k * k * 2.6;
      p.x += sin(a.y * 9.0 + r.y * 6.2832) * k * 0.05;
      p.z -= k * 0.2;
      col = colA;
      col.a *= 1.0 - smoothstep(0.5, 1.0, k);
      bk = bkA;
    } else {
      float k = clamp((1.0 - t) * 2.8 - (0.25 * (0.5 - b.y * 0.5) + r.x * 0.15), 0.0, 1.0);
      p = b;
      p.y -= k * k * 2.6;
      p.x += sin(b.y * 9.0 + r.y * 6.2832) * k * 0.05;
      p.z -= k * 0.2;
      col = colB;
      col.a *= 1.0 - smoothstep(0.5, 1.0, k);
      bk = bkB;
    }
  } else if (uTravel == 2) {
    float e = smoothstep(0.0, 1.0, t);
    if (max(bkA, bkB) > 0.5) {
      // A backfill slot on either side: no shared spot to slide between.
      float side = step(0.5, e);
      p = mix(a, b, side);
      col = mix(colA, colB, side);
      col.a *= smoothstep(0.0, 0.35, abs(e - 0.5));
      bk = mix(bkA, bkB, side);
    } else {
      p = mix(a, b, e);
      col = mix(colA, colB, e);
      bk = 0.0;
    }
  } else if (uTravel == 3) {
    // Intro: out of the depth, centre first. A point's start waits on its
    // distance from the middle (and a little on chance), then a critically
    // damped spring, x(s) = 1 - (1 + ws) e^(-ws), carries it home.
    float wait = length(b.xy) * 0.55 + r.x * 0.3;
    float s = max(0.0, t * uDur - wait);
    float e = 1.0 - (1.0 + 5.2 * s) * exp(-5.2 * s);
    vec3 start = vec3(b.xy * (0.35 + 0.3 * r.z), b.z - 2.4 - 2.6 * r.y);
    p = mix(start, b, e);
    float ang = (1.0 - e) * (1.0 - e) * (1.4 + 0.8 * r.z);
    float cs = cos(ang);
    float sn = sin(ang);
    p.xy = vec2(p.x * cs - p.y * sn, p.x * sn + p.y * cs);
    col = colB;
    // A faint far kernel from the first frame, full colour as it lands.
    col.a *= (0.3 + 0.7 * smoothstep(0.0, 0.6, e)) * smoothstep(0.0, 0.08, t);
    bk = bkB;
  } else {
    // Swarm: staggered, bowed through a swirl.
    float e = clamp((t - r.x * 0.35) / 0.65, 0.0, 1.0);
    e = e * e * (3.0 - 2.0 * e);
    float arc = sin(3.14159265 * e);
    p = mix(a, b, e);
    vec3 swirl = (r - 0.5) * 1.6 + vec3(0.0, 0.0, 0.6 * (r.z - 0.3));
    float ang = arc * (r.y - 0.5) * 2.4;
    float cs = cos(ang);
    float sn = sin(ang);
    p = vec3(p.x * cs - p.z * sn, p.y, p.x * sn + p.z * cs) + swirl * arc;
    col = mix(colA, colB, e);
    bk = mix(bkA, bkB, e);
  }

  p += restOffset(b, uTime, r, uDrift, uGather, uFocus);
  // Focus applies to the points that stay on the picture; the few Gather
  // lets go stay small glowing dust around it.
  float held = heldBy(r.x, uGather, uFocus);
  float focus = uFocus * held;

  // Scan: a band sweeping down the picture lights and lifts the points in it.
  float band = uScan > -8.0 ? exp(-pow((b.y - uScan) / 0.022, 2.0)) : 0.0;
  p.z += band * 0.06;

  // Splash: a soft lens that trails the cursor. The engine springs two
  // followers after it (uPointer.xy leads, uPointerLag lags) and the field's
  // strength (uPointer.z) eases in and lets go slowly; each point answers
  // to its own blend of the two, so the cloud parts like a wake, not all at
  // once. The push is dd · gaussian — nothing under the cursor's centre,
  // most a ring out, nothing far off — so it never flips direction.
  vec4 clip = uViewProj * vec4(p, 1.0);
  float amp = uPointer.z * uSplash;
  if (amp > 0.001) {
    vec2 ndc = clip.xy / clip.w;
    vec2 at = mix(uPointer.xy, uPointerLag, r.z);
    vec2 dd = (ndc - at) * vec2(uPointer.w, 1.0);
    float g = exp(-dot(dd, dd) / 0.05);
    p.xy += dd * g * amp * (1.2 + 0.9 * r.y);
    p.z += g * amp * (0.16 + 0.24 * r.z);
    clip = uViewProj * vec4(p, 1.0);
  }
  gl_Position = clip;
  // The backfill shows only once the cloud has landed (and never in flight).
  float showBack = smoothstep(0.45, 0.9, focus);

  vec3 c = col.rgb;
  if (uColorMode == 1) c = 1.0 - c;
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // The light: brightness carried in the light colour. Black stays (near)
  // black, so a tinted look keeps a dark backdrop dark instead of lifting it
  // to a flat slab of the tint.
  c = mix(c, uLight * (0.03 + lum * 1.5), uLightAmt);
  float alpha = col.a;
  if (uColorMode == 2) {
    // On white: ink, normal blending (full strength once focused).
    c *= mix(0.82, 1.0, focus);
    alpha *= mix(0.78, 1.0, focus);
    vCover = 1.0;
  } else {
    // On dark: light that adds up — until focus makes it an opaque dot.
    alpha *= mix(0.9, 1.0, focus);
    vCover = focus;
  }
  c += band * 0.6;
  vEdge = mix(0.45, 0.94, focus);
  vFocus = focus;

  float size = uPointSize * (3.2 / clip.w);
  size = mix(size, max(size, uCellPx * 2.3 / clip.w), focus) * (1.0 + band * 1.4);
  // The backfill is sparser than the picture (≤ 22 % of the points): bigger dots close it up.
  size *= 1.0 + 0.4 * bk;
  vMark = 0.0;
  if (uMarks > 0.5 && id % 499u == 0u) {
    // A sparse "+" on the picture's content (faint where it is dark).
    vMark = 1.0;
    size = uPointSize * 4.5;
    c = uColorMode == 2 ? vec3(0.08) : mix(vec3(1.0), uLight, 0.5);
    alpha = col.a * clamp(0.15 + lum * 1.2, 0.0, 0.9);
  }
  gl_PointSize = clamp(size, 1.0, 64.0);
  alpha *= mix(1.0, showBack, bk);
  vColor = vec4(c, alpha);
  if (uDepthPass > 0.5) {
    // The depth pre-pass: this point's depth, eased toward the far plane
    // by (1 − focus) so occlusion grows with the focus, plus a small bias so
    // a point never hides itself or its neighbours on the same surface.
    // Loose points hide nothing (moved outside the clip volume).
    float z = min(0.9999, mix(0.9999, gl_Position.z / gl_Position.w, focus) + 3e-4);
    gl_Position = held > 0.5 && bk < 0.5 ? vec4(gl_Position.xy, z * gl_Position.w, gl_Position.w) : vec4(0.0, 0.0, 2.0, 1.0);
  } else if (bk > 0.5) {
    // The backfill tests against the pre-pass on the same eased scale (a
    // shade farther), so whatever stands in front of it always wins.
    float z = min(0.99995, mix(0.9999, gl_Position.z / gl_Position.w, focus) + 6e-4);
    gl_Position.z = z * gl_Position.w;
  }
}
`;

export const POINTS_FRAG = /* glsl */ `#version 300 es
precision mediump float;

in vec4 vColor;
in float vMark;
in float vCover;
in float vEdge;
in float vFocus;
uniform highp float uDepthPass;
out vec4 outColor;

void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  if (vMark > 0.5) {
    if (uDepthPass > 0.5) discard;
    vec2 m = abs(q);
    if (min(m.x, m.y) > 0.11 || max(m.x, m.y) > 0.95) discard;
    outColor = vec4(vColor.rgb * vColor.a, vColor.a * vCover);
    return;
  }
  // A disc in flight, a squircle once focused: a few-px disc on a jittered
  // grid leaves pinholes between the dots, the rounder square closes them.
  vec2 q2 = q * q;
  float d = mix(dot(q, q), sqrt(q2.x * q2.x + q2.y * q2.y), vFocus);
  if (d > 1.0) discard;
  // Depth pre-pass: only the opaque core of a point hides what is behind it.
  if (uDepthPass > 0.5 && d > vEdge) discard;
  float a = vColor.a * (1.0 - smoothstep(vEdge, 1.0, d));
  // Premultiplied; alpha × vCover: 0 adds light, 1 covers what is behind.
  outColor = vec4(vColor.rgb * a, a * vCover);
}
`;

/** A full-screen triangle in the background colour at `uAlpha` (premultiplied). */
export const FADE_VERT = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

export const FADE_FRAG = /* glsl */ `#version 300 es
precision mediump float;
uniform vec3 uColor;
uniform float uAlpha;
out vec4 outColor;
void main() {
  outColor = vec4(uColor * uAlpha, uAlpha);
}
`;

/** The scene buffer (half-float when the GPU can render to it, so the
 *  trails fade all the way out) copied to the canvas. */
export const COPY_FRAG = /* glsl */ `#version 300 es
precision mediump float;
uniform sampler2D uScene;
out vec4 outColor;
void main() {
  outColor = vec4(texelFetch(uScene, ivec2(gl_FragCoord.xy), 0).rgb, 1.0);
}
`;
