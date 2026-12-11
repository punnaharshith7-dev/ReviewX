/**
 * Depth Swarm — the WebGL2 engine.
 *
 * Owns one canvas that fills its box, a 2D overlay for the trackers, the
 * depth estimator and the render loop:
 *
 *   picture ─▶ colour pixels (≤ 720 px) ─▶ brightness depth ─▶ cloud (now)
 *          └▶ model input (392 px) ─▶ worker: AI depth model
 *                                   ─▶ cloud (when it lands; settles in)
 *
 * Every cloud is two GPU buffers (xyz float32, rgba8) of the same point
 * count, so any two pictures pair up as attributes A → B and one
 * `drawArrays(POINTS)` draws the whole swarm; travel, drift, splash, scan
 * and colour all happen in the vertex shader (shaders.ts). Once a picture
 * has landed, Sharpness × `rest` (the focus) closes the points up into the
 * picture, and the same draw runs once more first, depth-only, so the near
 * surface hides the far one; the backfill (cloud.ts) shows backdrop where a
 * camera turn moves the subject aside. The scene renders into a buffer that
 * is faded, not cleared, while Trails is on, then copied to the canvas. The
 * cursor is a spring-damped field (`stepPointer`): it eases in after the
 * cursor and lets the points drift home slowly.
 *
 * The loop runs only while the canvas is on screen (IntersectionObserver)
 * and the tab is visible. Reduced motion: no drift, turn, splash or swarm —
 * pictures switch in place and the loop draws only on a change. A lost
 * WebGL context is rebuilt from the clouds kept on the CPU. Nothing is
 * allocated per frame (matrices, tracker maths and uniforms reuse their
 * arrays; tracker labels are rebuilt a few times a second).
 */

import { buildCloud, type PointCloud } from "./cloud";
import { lumaDepth, modelInputSize } from "./depth";
import { DepthEstimator } from "./estimator";
import { restOffset } from "./motion";
import { COPY_FRAG, FADE_FRAG, FADE_VERT, POINTS_FRAG, POINTS_VERT } from "./shaders";
import type { DepthMap, DepthSwarmSettings, PixelImage } from "./types";

/** Where the current picture's depth stands. */
export type DepthStatus = "luma" | "downloading" | "estimating" | "model" | "fallback";

export interface DepthSwarmStatus {
  depth: DepthStatus;
  /** Model download 0‥1 while `downloading`. */
  progress: number;
  /** Why the model fell back, if it did. */
  message: string | null;
}

export interface DepthSwarmEngineOptions {
  settings: DepthSwarmSettings;
  /** Points per picture (default: {@link pointBudget}). */
  points?: number;
  /** Backing-store cap on devicePixelRatio (default 2). */
  maxDpr?: number;
  canvasClassName?: string;
  /** Cursor splash + parallax (default true). */
  interactive?: boolean;
  /** Fly the first picture in out of the depth, centre first (default true). */
  intro?: boolean;
  /** Hold the cloud still (no drift, swarm, intro, autoplay). Omitted: follow
   *  the visitor's `prefers-reduced-motion`. The getlayers.ai stage passes its
   *  static mode, and ignores the OS setting. */
  reducedMotion?: boolean;
  onStatus?: (status: DepthSwarmStatus) => void;
  /** The picture on stage changed. */
  onPicture?: (index: number, count: number) => void;
}

/** A look to render a still of (a gallery tile): its id and settings. */
export interface DepthSwarmThumbJob {
  id: string;
  settings: DepthSwarmSettings;
}

/**
 * Points per picture by device: 131 072 on a desktop, 80 000 on a ≤ 4-core
 * machine, 40 000 on a phone / tablet (coarse pointer or a small screen).
 */
export const pointBudget = (): number => {
  if (typeof window === "undefined") return 131072;
  const coarse = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  const small = Math.min(window.screen.width, window.screen.height) < 700;
  if (coarse || small) return 40000;
  const cores = navigator.hardwareConcurrency || 4;
  return cores <= 4 ? 80000 : 131072;
};

const COLOUR_LONG_SIDE = 720;
const FOV = (35 * Math.PI) / 180;
const INTRO_SECONDS = 2.4;
/** The intro starts this much farther out and dollies in as the points land. */
const INTRO_DOLLY = 0.55;
const SETTLE_SECONDS = 1.4;
const TRAIL_FADE = 0.14;
/** A still's clock: the camera a little turned, a scan band a third down. */
const THUMB_TIME = 2.5;
/** A still frames the picture a little tighter than the stage. */
const THUMB_FILL = 1;

/** The share of the box the picture's fitting side spans (at z = 0, before the 0.3 pull-back). */
const FILL = 0.86;

interface Picture {
  src: string;
  seed: number;
  colour: PixelImage;
  modelInput: PixelImage;
  luma: PointCloud;
  model: PointCloud | null;
  modelState: "none" | "pending" | "done" | "failed";
}

interface ThumbTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  depth: WebGLRenderbuffer;
  /** The read-back buffer: `readPixels` lands here without a stall. */
  pbo: WebGLBuffer;
  w: number;
  h: number;
}

interface ThumbPending {
  pic: Picture;
  job: DepthSwarmThumbJob;
  cloud: PointCloud;
  sync: WebGLSync;
  w: number;
  h: number;
  /** Tracker brackets on the still: x, y per tracked point (device px), or null. */
  hud: Float32Array | null;
  hudColor: string;
}

interface ThumbEntry {
  cloud: PointCloud;
  settings: DepthSwarmSettings;
  image: ImageBitmap;
}

interface GpuCloud {
  pos: WebGLBuffer;
  col: WebGLBuffer;
}

interface Programs {
  points: WebGLProgram;
  fade: WebGLProgram;
  copy: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
}

/** Spring slots in `DepthSwarmEngine.springs` ([value, velocity] each). */
const SP = { leadX: 0, leadY: 1, lagX: 2, lagY: 3, field: 4, parX: 5, parY: 6 } as const;
const SPRING_COUNT = 7;
/** Spring rates (rad/s, critically damped): the lead follows the cursor in
 *  ~0.17 s (half-way), the lag in ~0.4 s; the field eases in over ~0.35 s
 *  and lets go over ~0.8 s; the parallax drifts after the cursor. */
const LEAD_RATE = 10;
const LAG_RATE = 4.2;
const FIELD_IN = 4.8;
const FIELD_OUT = 2.1;
const PARALLAX_RATE = 2.4;

/** One exact step of a critically damped spring toward `target` (slot `i`). */
const damp = (s: Float32Array, i: number, target: number, w: number, dt: number): void => {
  const x0 = s[i * 2] - target;
  const v = s[i * 2 + 1];
  const k = v + w * x0;
  const e = Math.exp(-w * dt);
  s[i * 2] = target + (x0 + k * dt) * e;
  s[i * 2 + 1] = (v - k * w * dt) * e;
};

const TRAVEL_CODE = { swarm: 0, melt: 1, settle: 2, intro: 3 } as const;
type TravelKind = keyof typeof TRAVEL_CODE;

const prefersReduced = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const hexRgb = (hex: string, out: Float32Array): void => {
  const n = parseInt(hex.slice(1, 7), 16);
  out[0] = ((n >> 16) & 255) / 255;
  out[1] = ((n >> 8) & 255) / 255;
  out[2] = (n & 255) / 255;
};

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Couldn't load ${src}`));
    img.src = src;
  });

const pixelsOf = (img: CanvasImageSource, sw: number, sh: number, w: number, h: number): PixelImage => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2D canvas unavailable");
  ctx.drawImage(img, 0, 0, sw, sh, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  return { width: w, height: h, data };
};

const compile = (gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram => {
  const make = (type: number, src: string) => {
    const s = gl.createShader(type);
    if (!s) throw new Error("createShader failed");
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error(gl.getShaderInfoLog(s) ?? "shader compile failed");
    }
    return s;
  };
  const p = gl.createProgram();
  if (!p) throw new Error("createProgram failed");
  const v = make(gl.VERTEX_SHADER, vs);
  const f = make(gl.FRAGMENT_SHADER, fs);
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  gl.linkProgram(p);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(gl.getProgramInfoLog(p) ?? "program link failed");
  }
  return p;
};

const UNIFORMS = [
  "uViewProj",
  "uTime",
  "uT",
  "uDur",
  "uTravel",
  "uScatterA",
  "uDepth",
  "uDrift",
  "uGather",
  "uPointSize",
  "uPointer",
  "uPointerLag",
  "uSplash",
  "uColorMode",
  "uLight",
  "uLightAmt",
  "uScan",
  "uMarks",
  "uFocus",
  "uCellPx",
  "uDepthPass",
] as const;

/**
 * Fill `out` with points for the trackers: opaque picture points (not the
 * backfill) that stay on the picture, spread over it. Returns how many were
 * found; the rest of `out` repeats the first.
 */
const chooseTrackers = (to: PointCloud, out: Int32Array): number => {
  const n = out.length;
  if (n === 0) return 0;
  let found = 0;
  const stride = Math.max(1, Math.floor(to.count / (n * 40)));
  for (let i = 7; i < to.count && found < n; i += stride) {
    // Opaque picture points only (alpha byte 128‥255; the backfill is < 128).
    if (to.colors[i * 4 + 3] < 228) continue;
    const x = to.positions[i * 3];
    const y = to.positions[i * 3 + 1];
    if (Math.abs(x) > to.halfW * 0.85 || Math.abs(y) > to.halfH * 0.85) continue;
    let near = false;
    for (let j = 0; j < found; j++) {
      const o = out[j];
      const dx = to.positions[o * 3] - x;
      const dy = to.positions[o * 3 + 1] - y;
      if (dx * dx + dy * dy < 0.06) {
        near = true;
        break;
      }
    }
    if (near) continue;
    out[found++] = i;
  }
  for (let j = found; j < n; j++) out[j] = out[0] ?? 0;
  return found;
};

export class DepthSwarmEngine {
  private readonly box: HTMLElement;
  private readonly opts: DepthSwarmEngineOptions;
  private readonly canvas: HTMLCanvasElement;
  private readonly hud: HTMLCanvasElement;
  private readonly hudCtx: CanvasRenderingContext2D;
  private readonly gl: WebGL2RenderingContext;
  private readonly count: number;
  private settings: DepthSwarmSettings;

  private prog: Programs | null = null;
  private gpu = new WeakMap<PointCloud, GpuCloud>();
  private readonly gpuAll = new Set<GpuCloud>();
  private sceneTex: WebGLTexture | null = null;
  private sceneFbo: WebGLFramebuffer | null = null;
  /** Depth for the focus pre-pass (the landed picture's near points hide the far ones). */
  private sceneDepth: WebGLRenderbuffer | null = null;
  private halfFloat = false;

  private readonly cache = new Map<string, Picture>();
  private pictures: Picture[] = [];
  private index = 0;
  private loadToken = 0;
  private estimator: DepthEstimator | null = null;
  private downloadProgress = 0;
  private modelMessage: string | null = null;

  // Travel: from (null = the intro scatter) → to over `travelDur` seconds.
  private from: PointCloud | null = null;
  private to: PointCloud | null = null;
  private travel: TravelKind = "swarm";
  private travelT = 1;
  private travelDur = 1;
  private idleFor = 0;
  /** 0‥1 — how settled the cloud is (rises as a travel lands, falls as one
   *  starts); × Sharpness it is the shader's `uFocus`. */
  private rest = 0;

  // Clock, camera, pointer.
  private time = 0;
  private last = 0;
  private raf = 0;
  private camDist = 3;
  private camTarget = 3;
  // The cursor field (see `stepPointer`): the raw cursor in NDC, whether it
  // is over the stage, how far it moved since the last frame, a tap's
  // impulse, and critically damped springs ([x, v] pairs) for the lead and
  // lag followers, the field's strength and the parallax.
  private pointerX = 0;
  private pointerY = 0;
  private hovering = false;
  private moved = 0;
  private speed = 0;
  private boost = 0;
  private readonly springs = new Float32Array(SPRING_COUNT * 2);
  private hudAlpha = 0;
  private frameNo = 0;
  /** The scene buffer holds a frame (trails may fade it rather than wipe it). */
  private cleared = false;

  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private visible = true;
  private reduced = false;
  private lost = false;
  private destroyed = false;
  private recording: HTMLCanvasElement | null = null;

  // Reused per frame — no allocation in the loop.
  private readonly viewProj = new Float32Array(16);
  private readonly bg = new Float32Array(3);
  private readonly light = new Float32Array(3);
  private readonly tmp = new Float32Array(3);
  private trackerIdx = new Int32Array(0);
  private trackerScreen = new Float32Array(0);
  private trackerLabels: string[] = [];
  private hudColor = "#ffffff";

  // Gallery stills (see "Thumbnails").
  private thumbJobs: readonly DepthSwarmThumbJob[] = [];
  private thumbSize = { width: 256, height: 160 };
  private onThumb: ((id: string, image: ImageBitmap | null) => void) | null = null;
  private readonly thumbCache = new Map<Picture, Map<string, ThumbEntry>>();
  private thumbTarget: ThumbTarget | null = null;
  private thumbPending: ThumbPending | null = null;
  private thumbEncoding = false;
  private thumbTimer: (() => void) | null = null;
  private thumbCanvas: HTMLCanvasElement | null = null;

  private resizeObserver: ResizeObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private readonly cleanups: (() => void)[] = [];

  constructor(box: HTMLElement, opts: DepthSwarmEngineOptions) {
    this.box = box;
    this.opts = opts;
    this.settings = opts.settings;
    this.count = Math.max(1000, Math.round(opts.points ?? pointBudget()));
    this.reduced = opts.reducedMotion ?? prefersReduced();

    this.canvas = document.createElement("canvas");
    if (opts.canvasClassName) this.canvas.className = opts.canvasClassName;
    Object.assign(this.canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%" });
    const gl = this.canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error("WebGL2 isn't available in this browser.");
    this.gl = gl;

    this.hud = document.createElement("canvas");
    Object.assign(this.hud.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      pointerEvents: "none",
    });
    const hudCtx = this.hud.getContext("2d");
    if (!hudCtx) throw new Error("2D canvas unavailable");
    this.hudCtx = hudCtx;

    this.initGL();
    this.applyColours();
    box.appendChild(this.canvas);
    box.appendChild(this.hud);

    const onLost = (e: Event) => {
      // preventDefault lets the browser restore the context.
      e.preventDefault();
      this.lost = true;
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      // Its sync and buffers died with the context; the job runs again.
      this.thumbPending = null;
      this.thumbTarget = null;
    };
    const onRestored = () => {
      if (this.destroyed) return;
      this.lost = false;
      this.initGL();
      this.wake();
      this.scheduleThumbs();
    };
    this.canvas.addEventListener("webglcontextlost", onLost);
    this.canvas.addEventListener("webglcontextrestored", onRestored);
    this.cleanups.push(() => {
      this.canvas.removeEventListener("webglcontextlost", onLost);
      this.canvas.removeEventListener("webglcontextrestored", onRestored);
    });

    this.resizeObserver = new ResizeObserver(() => {
      this.layout();
      this.wake();
    });
    this.resizeObserver.observe(box);
    this.layout();

    this.intersectionObserver = new IntersectionObserver(
      (entries) => {
        this.visible = entries.some((en) => en.isIntersecting);
        this.wake();
      },
      { rootMargin: "64px" },
    );
    this.intersectionObserver.observe(box);

    const onVisibility = () => this.wake();
    document.addEventListener("visibilitychange", onVisibility);
    this.cleanups.push(() => document.removeEventListener("visibilitychange", onVisibility));

    if (opts.reducedMotion === undefined && typeof window.matchMedia === "function") {
      const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
      const onMotion = () => {
        this.reduced = mq.matches;
        if (this.reduced) this.finishTravel();
        this.wake();
      };
      mq.addEventListener("change", onMotion);
      this.cleanups.push(() => mq.removeEventListener("change", onMotion));
    }

    if (opts.interactive !== false) this.bindPointer();
  }

  // ── Public API ────────────────────────────────────────────────────

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  /** Points per picture on this device. */
  getPointCount(): number {
    return this.count;
  }

  getIndex(): number {
    return this.index;
  }

  getStatus(): DepthSwarmStatus {
    const p = this.pictures[this.index];
    if (this.settings.depthSource === "luma" || !p) {
      return { depth: "luma", progress: 0, message: null };
    }
    if (p.model) return { depth: "model", progress: 1, message: null };
    if (p.modelState === "failed") return { depth: "fallback", progress: 0, message: this.modelMessage };
    if (this.downloadProgress < 1) {
      return { depth: "downloading", progress: this.downloadProgress, message: null };
    }
    return { depth: "estimating", progress: 1, message: null };
  }

  setSettings(next: DepthSwarmSettings): void {
    const prev = this.settings;
    this.settings = next;
    this.applyColours();
    if (next.trackers !== prev.trackers) this.pickTrackers();
    if (next.depthSource !== prev.depthSource) {
      if (this.travelT >= 1) this.settleToDepth();
      this.queueModel();
      this.emitStatus();
    }
    this.wake();
  }

  /**
   * Show these pictures (1‥4 image URLs, same-origin or CORS). Pictures seen
   * before are reused. Resolves with the URLs that failed to load.
   */
  async setPictures(srcs: readonly string[]): Promise<string[]> {
    const token = ++this.loadToken;
    const failed: string[] = [];
    const loaded = await Promise.all(
      srcs.map(async (src, i) => {
        const hit = this.cache.get(src);
        if (hit) return hit;
        try {
          const pic = await this.preparePicture(src, i + 1);
          this.cache.set(src, pic);
          return pic;
        } catch {
          failed.push(src);
          return null;
        }
      }),
    );
    if (token !== this.loadToken || this.destroyed) return failed;
    const next = loaded.filter((p): p is Picture => p !== null);
    // Free the pictures that left.
    for (const [src, pic] of this.cache) {
      if (!next.includes(pic)) {
        this.freeCloud(pic.luma);
        if (pic.model) this.freeCloud(pic.model);
        this.cache.delete(src);
        this.thumbCache.delete(pic);
      }
    }
    if (next.length === 0) {
      this.pictures = [];
      return failed;
    }
    const current = this.pictures[this.index];
    const first = this.to === null;
    this.pictures = next;
    const keep = current ? next.indexOf(current) : -1;
    if (keep >= 0) {
      this.index = keep;
    } else {
      this.index = 0;
      const target = this.cloudOf(next[0]);
      if (first) {
        this.from = this.opts.intro === false ? target : null;
        this.to = target;
        this.travel = "intro";
        this.travelDur = INTRO_SECONDS;
        this.travelT = this.opts.intro === false || this.reduced ? 1 : 0;
        if (this.travelT >= 1) this.from = target;
        this.onTargetChanged();
        if (this.travelT < 1) this.camDist = this.camTarget + INTRO_DOLLY;
      } else {
        this.travelTo(target, this.settings.travel, this.settings.travelTime);
      }
      this.opts.onPicture?.(this.index, next.length);
    }
    this.queueModel();
    this.emitStatus();
    this.wake();
    this.refreshThumbs();
    return failed;
  }

  /** Turn the page: travel to the next picture (or re-gather a single one). */
  next(): void {
    if (this.pictures.length === 0) return;
    this.goTo((this.index + 1) % this.pictures.length);
  }

  goTo(i: number): void {
    const p = this.pictures[i];
    if (!p) return;
    this.index = i;
    this.travelTo(this.cloudOf(p), this.settings.travel, this.settings.travelTime);
    this.opts.onPicture?.(i, this.pictures.length);
    this.emitStatus();
    this.refreshThumbs();
  }

  /** Play the intro again: the picture flies in out of the depth. */
  replayIntro(): void {
    if (!this.to || this.reduced) return;
    this.from = null;
    this.travel = "intro";
    this.travelDur = INTRO_SECONDS;
    this.travelT = 0;
    this.camDist = this.camTarget + INTRO_DOLLY;
    this.wake();
  }

  /** While on, every frame is also composited (points + trackers) into a
   *  2D canvas for `captureStream` — returned here. */
  setRecording(on: boolean): HTMLCanvasElement | null {
    if (!on) {
      this.recording = null;
      return null;
    }
    const c = document.createElement("canvas");
    c.width = this.canvas.width;
    c.height = this.canvas.height;
    this.recording = c;
    this.wake();
    return c;
  }

  /** The current frame (points + trackers) as a PNG data URL at `scale` × the CSS size. */
  capture(scale = 2): string | null {
    if (this.lost || !this.prog || !this.to) return null;
    const gl = this.gl;
    const maxSize = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number, 4096);
    const k = Math.min(scale, maxSize / Math.max(this.cssW, this.cssH));
    const w = Math.max(1, Math.round(this.cssW * k));
    const h = Math.max(1, Math.round(this.cssH * k));
    const prevW = this.canvas.width;
    const prevH = this.canvas.height;
    this.allocate(w, h);
    this.render(k, true);
    const out = document.createElement("canvas");
    out.width = w;
    out.height = h;
    const ctx = out.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(this.canvas, 0, 0);
    if (this.hudAlpha > 0.01) ctx.drawImage(this.hud, 0, 0);
    const url = out.toDataURL("image/png");
    this.allocate(prevW, prevH);
    this.render(this.dpr, true);
    return url;
  }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.thumbTimer?.();
    this.thumbTimer = null;
    this.onThumb = null;
    this.thumbCache.clear();
    this.resizeObserver?.disconnect();
    this.intersectionObserver?.disconnect();
    for (const c of this.cleanups) c();
    this.estimator?.destroy();
    this.estimator = null;
    if (!this.lost && !this.gl.isContextLost()) {
      for (const g of this.gpuAll) {
        this.gl.deleteBuffer(g.pos);
        this.gl.deleteBuffer(g.col);
      }
      this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
    this.gpuAll.clear();
    this.canvas.remove();
    this.hud.remove();
  }

  // ── Thumbnails ────────────────────────────────────────────────────
  //
  // Gallery stills: each look rendered on the picture on stage, as the stage
  // would show it settled. No second context: the stage's own GL draws one
  // still at a time into a small framebuffer of its own (fewer points; the
  // canvas is never drawn to, so the stage never shows it), in idle time and
  // never during a flight. `readPixels` goes into a pixel buffer behind a
  // fence and is collected in a later idle slot, so the main thread never
  // waits on the GPU. Stills are kept per picture and look (redone when the
  // picture's depth improves) and handed out as ImageBitmaps.

  /**
   * Render a still of each look on the current picture at `size` device px
   * and hand each to `onThumb`; again whenever the picture changes (cached
   * ones at once, `null` for a look with no still of the new picture yet).
   * Once the current picture's stills are done, the other pictures' are
   * drawn ahead, so switching pictures shows theirs at once. An empty list
   * stops.
   */
  setThumbnails(
    jobs: readonly DepthSwarmThumbJob[],
    size: { width: number; height: number },
    onThumb: (id: string, image: ImageBitmap | null) => void,
  ): void {
    this.thumbJobs = jobs;
    this.thumbSize = { width: Math.max(16, Math.round(size.width)), height: Math.max(16, Math.round(size.height)) };
    this.onThumb = onThumb;
    this.refreshThumbs();
  }

  /** The cloud a look wears on a picture. */
  private thumbCloud(p: Picture, s: DepthSwarmSettings): PointCloud {
    return s.depthSource === "model" && p.model ? p.model : p.luma;
  }

  /** The still for a job on a picture, if it is up to date. */
  private freshThumb(p: Picture, job: DepthSwarmThumbJob): ThumbEntry | null {
    const hit = this.thumbCache.get(p)?.get(job.id);
    if (!hit || hit.settings !== job.settings || hit.cloud !== this.thumbCloud(p, job.settings)) return null;
    return hit;
  }

  /** Hand out the current picture's stills (null where none is ready); queue the rest. */
  private refreshThumbs(): void {
    const p = this.pictures[this.index];
    const cb = this.onThumb;
    if (!p || !cb) return;
    for (const job of this.thumbJobs) {
      const hit = this.thumbCache.get(p)?.get(job.id);
      cb(job.id, hit && hit.settings === job.settings ? hit.image : null);
    }
    this.scheduleThumbs();
  }

  /**
   * The next still to draw: the current picture's first, then the other
   * pictures' (ahead of a switch). A look on the depth model waits for an
   * off-stage picture's model, rather than being drawn twice.
   */
  private nextThumb(): { pic: Picture; job: DepthSwarmThumbJob } | null {
    const cur = this.pictures[this.index];
    if (!cur) return null;
    const job = this.thumbJobs.find((j) => !this.freshThumb(cur, j));
    if (job) return { pic: cur, job };
    for (const pic of this.pictures) {
      if (pic === cur) continue;
      const ahead = this.thumbJobs.find(
        (j) =>
          !this.freshThumb(pic, j) && !(j.settings.depthSource === "model" && pic.modelState === "pending"),
      );
      if (ahead) return { pic, job: ahead };
    }
    return null;
  }

  private scheduleThumbs(delay = 0): void {
    if (this.thumbTimer || this.destroyed || !this.onThumb) return;
    if (delay > 0) {
      const id = window.setTimeout(() => {
        this.thumbTimer = null;
        this.scheduleThumbs();
      }, delay);
      this.thumbTimer = () => window.clearTimeout(id);
      return;
    }
    const run = (deadline?: IdleDeadline) => {
      this.thumbTimer = null;
      this.pumpThumbs(deadline);
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(run, { timeout: 1000 });
      this.thumbTimer = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(() => run(), 50);
      this.thumbTimer = () => window.clearTimeout(id);
    }
  }

  /** One step: collect a finished read-back, or draw the next still. */
  private pumpThumbs(deadline?: IdleDeadline): void {
    if (this.destroyed || this.lost || !this.onThumb || this.thumbEncoding) return;
    const gl = this.gl;
    const pend = this.thumbPending;
    if (pend) {
      const st = gl.clientWaitSync(pend.sync, 0, 0);
      if (st === gl.TIMEOUT_EXPIRED) {
        this.scheduleThumbs(16);
        return;
      }
      gl.deleteSync(pend.sync);
      this.thumbPending = null;
      const target = this.thumbTarget;
      if (st === gl.WAIT_FAILED || !target || target.w !== pend.w || target.h !== pend.h) {
        this.scheduleThumbs();
        return;
      }
      const px = new Uint8Array(pend.w * pend.h * 4);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, target.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      void this.finishThumb(pend, px);
      return;
    }
    if (!this.to || !this.prog) return;
    const next = this.nextThumb();
    if (!next) return;
    // Never during a flight or a landing, and only in a real idle slot.
    if (this.travelT < 1 || this.rest < 0.9) {
      this.scheduleThumbs(250);
      return;
    }
    if (deadline && !deadline.didTimeout && deadline.timeRemaining() < 4) {
      this.scheduleThumbs();
      return;
    }
    this.drawThumb(next.pic, next.job);
    this.scheduleThumbs();
  }

  private thumbTargetOf(w: number, h: number): ThumbTarget | null {
    const old = this.thumbTarget;
    if (old && old.w === w && old.h === h) return old;
    const gl = this.gl;
    if (old) {
      gl.deleteFramebuffer(old.fbo);
      gl.deleteTexture(old.tex);
      gl.deleteRenderbuffer(old.depth);
      gl.deleteBuffer(old.pbo);
      this.thumbTarget = null;
    }
    const fbo = gl.createFramebuffer();
    const tex = gl.createTexture();
    const depth = gl.createRenderbuffer();
    const pbo = gl.createBuffer();
    if (!fbo || !tex || !depth || !pbo) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h * 4, gl.STREAM_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.thumbTarget = { fbo, tex, depth, pbo, w, h };
    return this.thumbTarget;
  }

  /** Draw one look settled on `p` into the still's framebuffer and start its read-back. */
  private drawThumb(p: Picture, job: DepthSwarmThumbJob): void {
    const { width: w, height: h } = this.thumbSize;
    const target = this.thumbTargetOf(w, h);
    if (!target) return;
    const gl = this.gl;
    const cloud = this.thumbCloud(p, job.settings);
    // The stage's state, borrowed for one draw and put back.
    const saved = {
      settings: this.settings,
      from: this.from,
      to: this.to,
      travel: this.travel,
      travelT: this.travelT,
      rest: this.rest,
      time: this.time,
      camDist: this.camDist,
      cssW: this.cssW,
      cssH: this.cssH,
      springs: this.springs.slice(),
    };
    try {
      const s: DepthSwarmSettings = { ...job.settings, trails: false };
      this.settings = s;
      this.applyColours();
      const hudColor = this.hudColor;
      this.from = cloud;
      this.to = cloud;
      this.travel = "settle";
      this.travelT = 1;
      this.rest = 1;
      this.time = THUMB_TIME;
      this.springs.fill(0);
      this.cssW = w;
      this.cssH = h;
      const tanH = Math.tan(FOV / 2);
      this.camDist =
        Math.max(cloud.halfH / (tanH * THUMB_FILL), cloud.halfW / (tanH * (w / h) * THUMB_FILL)) + 0.15;
      // A miniature of the stage: the points shrink with the picture (k = the
      // still's px per world unit over the stage's), down to 1 px; below
      // that a loose (glowing) look draws fewer of them so it covers what
      // it covers on the stage instead of adding up to a white wash, and a
      // focused look closes its cells up whatever the count.
      const k = (h / this.camDist) / (Math.max(1, this.canvas.height) / Math.max(0.1, this.camTarget));
      const px = this.dpr * k;
      const onStage = this.count * Math.max(0.01, s.density);
      const dot = s.pointSize * px * (3.2 / this.camDist);
      // (× 3: a still is seen small, and the stage's soft-edged dots read denser than their area.)
      const loose = onStage * Math.min(1, 3 * dot * dot);
      const focused = Math.min(onStage, w * h * 0.7);
      const sharp = Math.min(1, Math.max(0, s.sharpness));
      const limit = Math.round(loose + (focused - loose) * sharp * sharp);
      if (!this.drawScene(target.fbo, w, h, px, false, Math.max(1000, limit))) return;
      const hud = s.track || s.links ? this.thumbHud(cloud, w, h) : null;
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.fbo);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, target.pbo);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) return;
      gl.flush();
      this.thumbPending = { pic: p, job, cloud, sync, w, h, hud, hudColor };
    } finally {
      this.settings = saved.settings;
      this.from = saved.from;
      this.to = saved.to;
      this.travel = saved.travel;
      this.travelT = saved.travelT;
      this.rest = saved.rest;
      this.time = saved.time;
      this.camDist = saved.camDist;
      this.cssW = saved.cssW;
      this.cssH = saved.cssH;
      this.springs.set(saved.springs);
      this.applyColours();
    }
  }

  /** The trackers a still shows, through the still's camera (x, y pairs in device px; NaN = behind). */
  private thumbHud(cloud: PointCloud, w: number, h: number): Float32Array | null {
    const s = this.settings;
    const idx = new Int32Array(Math.max(0, Math.round(s.trackers)));
    const n = chooseTrackers(cloud, idx);
    if (n === 0) return null;
    const m = this.viewProj;
    const o = new Float32Array(3);
    const out = new Float32Array(n * 2);
    for (let k = 0; k < n; k++) {
      const i = idx[k];
      const x = cloud.positions[i * 3];
      const y = cloud.positions[i * 3 + 1];
      const z = cloud.positions[i * 3 + 2] * s.depth;
      restOffset(x, y, i, this.time, this.reduced ? 0 : s.drift, s.gather, this.focus(), o);
      const px = x + o[0];
      const py = y + o[1];
      const pz = z + o[2];
      const cw = m[3] * px + m[7] * py + m[11] * pz + m[15];
      if (cw <= 0.01) {
        out[k * 2] = NaN;
        continue;
      }
      out[k * 2] = ((m[0] * px + m[4] * py + m[8] * pz + m[12]) / cw) * 0.5 * w + 0.5 * w;
      out[k * 2 + 1] = (0.5 - ((m[1] * px + m[5] * py + m[9] * pz + m[13]) / cw) * 0.5) * h;
    }
    return out;
  }

  /** Pixels (bottom-up) → the still with its trackers → an ImageBitmap → the gallery. */
  private async finishThumb(pend: ThumbPending, px: Uint8Array): Promise<void> {
    this.thumbEncoding = true;
    try {
      const { w, h } = pend;
      const flipped = new Uint8ClampedArray(w * h * 4);
      const row = w * 4;
      for (let y = 0; y < h; y++) flipped.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row);
      const c = this.thumbCanvas ?? document.createElement("canvas");
      this.thumbCanvas = c;
      if (c.width !== w) c.width = w;
      if (c.height !== h) c.height = h;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.putImageData(new ImageData(flipped, w, h), 0, 0);
      const pts = pend.hud;
      if (pts) {
        const s = pend.job.settings;
        const n = pts.length / 2;
        ctx.save();
        ctx.strokeStyle = pend.hudColor;
        ctx.lineWidth = 1;
        if (s.links) {
          ctx.globalAlpha = 0.35;
          ctx.beginPath();
          for (let k = 0; k < n; k++) {
            const b = (k + 1) % n;
            if (Number.isNaN(pts[k * 2]) || Number.isNaN(pts[b * 2])) continue;
            ctx.moveTo(pts[k * 2], pts[k * 2 + 1]);
            ctx.lineTo(pts[b * 2], pts[b * 2 + 1]);
          }
          ctx.stroke();
        }
        if (s.track) {
          const r = 4;
          const l = 2;
          ctx.globalAlpha = 0.85;
          ctx.beginPath();
          for (let k = 0; k < n; k++) {
            const x = pts[k * 2];
            const y = pts[k * 2 + 1];
            if (Number.isNaN(x)) continue;
            ctx.moveTo(x - r, y - r + l);
            ctx.lineTo(x - r, y - r);
            ctx.lineTo(x - r + l, y - r);
            ctx.moveTo(x + r - l, y + r);
            ctx.lineTo(x + r, y + r);
            ctx.lineTo(x + r, y + r - l);
          }
          ctx.stroke();
        }
        ctx.restore();
      }
      const image = await createImageBitmap(c);
      if (this.destroyed || !this.pictures.includes(pend.pic)) return;
      let byLook = this.thumbCache.get(pend.pic);
      if (!byLook) {
        byLook = new Map();
        this.thumbCache.set(pend.pic, byLook);
      }
      byLook.set(pend.job.id, { cloud: pend.cloud, settings: pend.job.settings, image });
      if (this.pictures[this.index] === pend.pic) this.onThumb?.(pend.job.id, image);
    } catch {
      // A still that fails is left out (its tile keeps the swatch).
    } finally {
      this.thumbEncoding = false;
      this.scheduleThumbs();
    }
  }


  // ── Pictures and depth ────────────────────────────────────────────

  private async preparePicture(src: string, seed: number): Promise<Picture> {
    const img = await loadImage(src);
    const sw = img.naturalWidth;
    const sh = img.naturalHeight;
    if (!sw || !sh) throw new Error("empty image");
    const k = Math.min(1, COLOUR_LONG_SIDE / Math.max(sw, sh));
    const colour = pixelsOf(img, sw, sh, Math.max(1, Math.round(sw * k)), Math.max(1, Math.round(sh * k)));
    const m = modelInputSize(sw, sh);
    const modelInput = pixelsOf(img, sw, sh, m.width, m.height);
    const lk = 160 / Math.max(sw, sh);
    const small = pixelsOf(img, sw, sh, Math.max(2, Math.round(sw * lk)), Math.max(2, Math.round(sh * lk)));
    const luma = buildCloud(colour, lumaDepth(small), this.count, seed);
    return { src, seed, colour, modelInput, luma, model: null, modelState: "none" };
  }

  private cloudOf(p: Picture): PointCloud {
    return this.settings.depthSource === "model" && p.model ? p.model : p.luma;
  }

  /** Estimate model depth for every picture still without it, current first. */
  private queueModel(): void {
    if (this.settings.depthSource !== "model" || this.destroyed) return;
    const order = [...this.pictures.slice(this.index), ...this.pictures.slice(0, this.index)];
    for (const p of order) {
      if (p.modelState !== "none") continue;
      p.modelState = "pending";
      if (!this.estimator) {
        this.estimator = new DepthEstimator();
        this.estimator.onProgress = (loaded, total) => {
          this.downloadProgress = total > 0 ? Math.min(1, loaded / total) : 0;
          this.emitStatus();
        };
      }
      this.estimator.estimate(p.modelInput).then(
        (map) => this.onModelDepth(p, map),
        (err: unknown) => {
          p.modelState = "failed";
          this.modelMessage = err instanceof Error ? err.message : "The depth model failed.";
          this.emitStatus();
        },
      );
    }
  }

  private onModelDepth(p: Picture, map: DepthMap): void {
    if (this.destroyed) return;
    this.downloadProgress = 1;
    // On the brightness cloud's layout: the settle then only deepens it.
    p.model = buildCloud(p.colour, map, this.count, p.seed, p.luma.back);
    p.modelState = "done";
    // Mid-flight (the intro, or a travel to this picture) it waits for the
    // landing (`step`), so a flight is never cut short by a depth swap.
    if (this.travelT >= 1) this.settleToDepth();
    this.refreshThumbs();
    this.emitStatus();
  }

  /** The picture on stage, on the depth it should wear now, if it isn't. */
  private settleToDepth(): void {
    const p = this.pictures[this.index];
    if (!p || !this.to) return;
    const want = this.cloudOf(p);
    if (want === this.to || (want !== p.luma && want !== p.model)) return;
    if (this.to !== p.luma && this.to !== p.model) return;
    this.travelTo(want, "settle", SETTLE_SECONDS);
  }

  private emitStatus(): void {
    this.opts.onStatus?.(this.getStatus());
  }

  // ── Travel ────────────────────────────────────────────────────────

  private travelTo(target: PointCloud, kind: TravelKind, seconds: number): void {
    // A travel already under way: start from where it was heading.
    this.from = this.to ?? target;
    this.to = target;
    this.travel = kind;
    this.travelDur = Math.max(0.05, seconds);
    this.travelT = this.reduced ? 1 : 0;
    if (this.travelT >= 1) this.from = target;
    this.idleFor = 0;
    this.onTargetChanged();
    this.wake();
  }

  private finishTravel(): void {
    this.travelT = 1;
    if (this.to) this.from = this.to;
  }

  private onTargetChanged(): void {
    const to = this.to;
    if (!to) return;
    const tanH = Math.tan(FOV / 2);
    const aspect = this.cssW / Math.max(1, this.cssH);
    const fitH = to.halfH / (tanH * FILL);
    const fitW = to.halfW / (tanH * aspect * FILL);
    this.camTarget = Math.max(fitH, fitW) + 0.3;
    if (this.travelT >= 1 || this.from === null) this.camDist = this.camTarget;
    this.pickTrackers();
  }

  private pickTrackers(): void {
    const to = this.to;
    const n = to ? Math.max(0, Math.round(this.settings.trackers)) : 0;
    if (this.trackerIdx.length !== n) {
      this.trackerIdx = new Int32Array(n);
      this.trackerScreen = new Float32Array(n * 3);
      this.trackerLabels = new Array<string>(n).fill("");
    }
    if (!to || n === 0) return;
    chooseTrackers(to, this.trackerIdx);
    this.trackerLabels.fill("");
  }

  // ── GL setup ──────────────────────────────────────────────────────

  private initGL(): void {
    const gl = this.gl;
    const points = compile(gl, POINTS_VERT, POINTS_FRAG);
    const fade = compile(gl, FADE_VERT, FADE_FRAG);
    const copy = compile(gl, FADE_VERT, COPY_FRAG);
    const u: Record<string, WebGLUniformLocation | null> = {};
    for (const name of UNIFORMS) u[name] = gl.getUniformLocation(points, name);
    u.fadeColor = gl.getUniformLocation(fade, "uColor");
    u.fadeAlpha = gl.getUniformLocation(fade, "uAlpha");
    u.copyScene = gl.getUniformLocation(copy, "uScene");
    this.prog = { points, fade, copy, u };
    // Buffers from before a context loss are gone; re-upload lazily.
    this.gpu = new WeakMap();
    this.gpuAll.clear();
    this.halfFloat = gl.getExtension("EXT_color_buffer_float") !== null;
    this.sceneTex = null;
    this.sceneFbo = null;
    this.sceneDepth = null;
    this.thumbTarget = null;
    this.thumbPending = null;
    this.allocate(this.canvas.width || 1, this.canvas.height || 1);
  }

  private gpuOf(cloud: PointCloud): GpuCloud | null {
    const hit = this.gpu.get(cloud);
    if (hit) return hit;
    const gl = this.gl;
    const pos = gl.createBuffer();
    const col = gl.createBuffer();
    if (!pos || !col) return null;
    gl.bindBuffer(gl.ARRAY_BUFFER, pos);
    gl.bufferData(gl.ARRAY_BUFFER, cloud.positions, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, col);
    gl.bufferData(gl.ARRAY_BUFFER, cloud.colors, gl.STATIC_DRAW);
    const g = { pos, col };
    this.gpu.set(cloud, g);
    this.gpuAll.add(g);
    return g;
  }

  private freeCloud(cloud: PointCloud): void {
    const g = this.gpu.get(cloud);
    if (!g) return;
    this.gpu.delete(cloud);
    this.gpuAll.delete(g);
    if (!this.lost) {
      this.gl.deleteBuffer(g.pos);
      this.gl.deleteBuffer(g.col);
    }
  }

  /** Size the canvas, the overlay and the scene buffer (device px). */
  private allocate(w: number, h: number): void {
    const gl = this.gl;
    this.canvas.width = w;
    this.canvas.height = h;
    this.hud.width = w;
    this.hud.height = h;
    if (this.lost) return;
    if (this.sceneTex) gl.deleteTexture(this.sceneTex);
    if (this.sceneFbo) gl.deleteFramebuffer(this.sceneFbo);
    if (this.sceneDepth) gl.deleteRenderbuffer(this.sceneDepth);
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this.halfFloat) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && this.halfFloat) {
      // Half-float isn't renderable after all: fall back to 8-bit.
      this.halfFloat = false;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    const depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.sceneTex = tex;
    this.sceneFbo = fbo;
    this.sceneDepth = depth;
    this.cleared = false;
  }

  private layout(): void {
    const r = this.box.getBoundingClientRect();
    this.cssW = Math.max(1, r.width);
    this.cssH = Math.max(1, r.height);
    this.dpr = Math.min(window.devicePixelRatio || 1, this.opts.maxDpr ?? 2);
    const w = Math.max(1, Math.round(this.cssW * this.dpr));
    const h = Math.max(1, Math.round(this.cssH * this.dpr));
    if (w !== this.canvas.width || h !== this.canvas.height) this.allocate(w, h);
    if (this.recording) {
      this.recording.width = w;
      this.recording.height = h;
    }
    this.onTargetChanged();
  }

  private applyColours(): void {
    const s = this.settings;
    hexRgb(s.background, this.bg);
    hexRgb(s.light, this.light);
    this.hudColor = s.colorMode === "white" ? "#18181b" : s.light;
  }

  // ── Pointer ───────────────────────────────────────────────────────

  private bindPointer(): void {
    const box = this.box;
    let lastX = 0;
    let lastY = 0;
    let has = false;
    const toNdc = (e: PointerEvent) => {
      const r = this.canvas.getBoundingClientRect();
      return [((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2] as const;
    };
    // Arriving: the followers start under the cursor (their strength is
    // still 0), so the field never sweeps in from the centre.
    const enter = (x: number, y: number) => {
      const sp = this.springs;
      for (const [i, v] of [
        [SP.leadX, x],
        [SP.leadY, y],
        [SP.lagX, x],
        [SP.lagY, y],
      ] as const) {
        sp[i * 2] = v;
        sp[i * 2 + 1] = 0;
      }
    };
    const onMove = (e: PointerEvent) => {
      if (this.reduced) return;
      const [x, y] = toNdc(e);
      if (has) this.moved += Math.hypot(x - lastX, y - lastY);
      else if (this.springs[SP.field * 2] < 0.02) enter(x, y);
      has = true;
      this.hovering = true;
      lastX = x;
      lastY = y;
      this.pointerX = x;
      this.pointerY = y;
      this.wake();
    };
    const onDown = (e: PointerEvent) => {
      if (this.reduced) return;
      const [x, y] = toNdc(e);
      if (!has && this.springs[SP.field * 2] < 0.02) enter(x, y);
      has = true;
      this.hovering = true;
      lastX = x;
      lastY = y;
      this.pointerX = x;
      this.pointerY = y;
      // A tap / click: an impulse the field eases into, not a jump.
      this.boost = 1;
      this.wake();
    };
    const onLeave = () => {
      has = false;
      this.hovering = false;
      this.wake();
    };
    box.addEventListener("pointermove", onMove, { passive: true });
    box.addEventListener("pointerdown", onDown, { passive: true });
    box.addEventListener("pointerleave", onLeave, { passive: true });
    box.addEventListener("pointercancel", onLeave, { passive: true });
    this.cleanups.push(() => {
      box.removeEventListener("pointermove", onMove);
      box.removeEventListener("pointerdown", onDown);
      box.removeEventListener("pointerleave", onLeave);
      box.removeEventListener("pointercancel", onLeave);
    });
  }

  // ── Loop ──────────────────────────────────────────────────────────

  private canRun(): boolean {
    return !this.destroyed && !this.lost && this.visible && !document.hidden && this.to !== null;
  }

  private wake(): void {
    if (this.raf || !this.canRun()) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private busy(): boolean {
    if (!this.reduced) return true;
    return this.travelT < 1 || Math.abs(this.camDist - this.camTarget) > 1e-3;
  }

  private readonly frame = (now: number): void => {
    this.raf = 0;
    if (!this.canRun()) return;
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.step(dt);
    this.render(this.dpr, false);
    if (this.recording) {
      const ctx = this.recording.getContext("2d");
      if (ctx) {
        ctx.drawImage(this.canvas, 0, 0);
        if (this.hudAlpha > 0.01) ctx.drawImage(this.hud, 0, 0);
      }
    }
    if (this.busy() || this.recording) this.raf = requestAnimationFrame(this.frame);
  };

  private step(dt: number): void {
    const s = this.settings;
    if (!this.reduced) this.time += dt;
    if (this.travelT < 1) {
      this.travelT = Math.min(1, this.travelT + dt / this.travelDur);
      if (this.travelT >= 1) {
        this.finishTravel();
        // A better depth map that landed mid-flight takes over now.
        this.settleToDepth();
      }
    } else if (s.autoplay && this.pictures.length > 1 && !this.reduced) {
      this.idleFor += dt;
      if (this.idleFor >= s.hold) this.next();
    }
    // Focus: pulled in over the last quarter of a travel and just after it
    // lands, let go fast when the next one starts.
    // A settle keeps the focus: the points only slide in depth.
    // The intro's points land on springs well before its end, so it focuses
    // from mid-way (they sharpen as they arrive) instead of in the last beat.
    const restTarget =
      this.travel === "settle"
        ? 1
        : this.travel === "intro"
          ? Math.min(1, Math.max(0, (this.travelT - 0.45) / 0.45))
          : Math.min(1, Math.max(0, (this.travelT - 0.75) / 0.25));
    const restRate = restTarget > this.rest ? 2.5 : 6;
    this.rest += (restTarget - this.rest) * (this.reduced ? 1 : 1 - Math.exp(-dt * restRate));
    const ease = 1 - Math.exp(-dt * 2.2);
    this.camDist += (this.camTarget - this.camDist) * (this.reduced ? 1 : ease);
    this.stepPointer(dt);
    const hudOn = (s.track || s.links) && (this.travelT >= 1 || this.travel === "settle");
    const he = 1 - Math.exp(-dt * 5);
    this.hudAlpha += ((hudOn ? 1 : 0) - this.hudAlpha) * (this.reduced ? 1 : he);
    this.frameNo++;
  }

  /**
   * The cursor field, eased: the cursor's speed (smoothed) and presence set a
   * target strength — a gentle lens while it rests over the stage, more
   * while it moves, a tap's impulse on top — that the field springs toward,
   * quicker in than out, so the points part a beat after the cursor arrives
   * and drift home slowly after it leaves. Two followers trail the cursor
   * (the shader blends them per point: a wake); the parallax springs after
   * it too. Under reduced motion everything rests at 0.
   */
  private stepPointer(dt: number): void {
    const sp = this.springs;
    const raw = dt > 0 ? this.moved / dt : 0;
    this.moved = 0;
    this.speed += (Math.min(raw, 6) - this.speed) * (1 - Math.exp(-dt * 6));
    this.boost *= Math.exp(-dt * 2.2);
    const on = this.hovering && !this.reduced;
    const target = on ? Math.min(1.25, 0.35 + 0.7 * Math.min(1, this.speed / 2.5) + 0.6 * this.boost) : 0;
    const field = sp[SP.field * 2];
    damp(sp, SP.field, target, target > field ? FIELD_IN : FIELD_OUT, dt);
    if (sp[SP.field * 2] < 0) sp[SP.field * 2] = 0;
    damp(sp, SP.leadX, this.pointerX, LEAD_RATE, dt);
    damp(sp, SP.leadY, this.pointerY, LEAD_RATE, dt);
    damp(sp, SP.lagX, sp[SP.leadX * 2], LAG_RATE, dt);
    damp(sp, SP.lagY, sp[SP.leadY * 2], LAG_RATE, dt);
    damp(sp, SP.parX, on ? this.pointerX : 0, PARALLAX_RATE, dt);
    damp(sp, SP.parY, on ? this.pointerY : 0, PARALLAX_RATE, dt);
  }

  /** Sharpness × settled — the shader's `uFocus` and the trackers' mirror of it. */
  private focus(): number {
    return Math.min(1, Math.max(0, this.settings.sharpness)) * this.rest;
  }

  private updateViewProj(): void {
    const s = this.settings;
    const motion = this.reduced ? 0 : 1;
    const t = this.time;
    const px = this.springs[SP.parX * 2];
    const py = this.springs[SP.parY * 2];
    const yaw = motion * (s.turn * 0.55 * Math.sin(t * 0.21) + px * 0.16 * (0.3 + s.turn));
    const pitch = motion * (s.turn * 0.12 * Math.sin(t * 0.13) - py * 0.1 * (0.3 + s.turn));
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const aspect = this.cssW / Math.max(1, this.cssH);
    const f = 1 / Math.tan(FOV / 2);
    const near = 0.05;
    const far = 40;
    const nf = 1 / (near - far);
    const A = (far + near) * nf;
    const B = 2 * far * near * nf;
    const fa = f / aspect;
    const d = this.camDist;
    const m = this.viewProj;
    // V = T(0, 0, −d) · Rx(pitch) · Ry(yaw); P · V by columns: (fa·x, f·y, A·z + B·w, −z).
    // column 0 = (cy, sp·sy, −cp·sy, 0)
    m[0] = fa * cy;
    m[1] = f * sp * sy;
    m[2] = A * -cp * sy;
    m[3] = cp * sy;
    // column 1 = (0, cp, sp, 0)
    m[4] = 0;
    m[5] = f * cp;
    m[6] = A * sp;
    m[7] = -sp;
    // column 2 = (sy, −sp·cy, cp·cy, 0)
    m[8] = fa * sy;
    m[9] = f * -sp * cy;
    m[10] = A * cp * cy;
    m[11] = -cp * cy;
    // column 3 = (0, 0, −d, 1)
    m[12] = 0;
    m[13] = 0;
    m[14] = A * -d + B;
    m[15] = d;
  }

  private bindCloud(g: GpuCloud, posLoc: number, colLoc: number): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, g.pos);
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.col);
    gl.enableVertexAttribArray(colLoc);
    gl.vertexAttribPointer(colLoc, 4, gl.UNSIGNED_BYTE, true, 0, 0);
  }

  /** Draw one frame at `pxScale` device px per CSS px. `fresh` clears the trails. */
  private render(pxScale: number, fresh: boolean): void {
    const prog = this.prog;
    if (!prog || this.lost) return;
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    // Background: a full wipe, or a translucent one that leaves trails.
    const trails = this.settings.trails && !this.reduced && !fresh && this.cleared;
    if (!this.drawScene(this.sceneFbo, w, h, pxScale, trails, this.count)) return;
    this.cleared = true;

    // To the canvas.
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(prog.copy);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.uniform1i(prog.u.copyScene, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Trackers.
    const ctx = this.hudCtx;
    ctx.clearRect(0, 0, w, h);
    if (this.hudAlpha > 0.01) this.drawHud(ctx, w, h, pxScale);
  }

  /**
   * The swarm into `fbo` (w × h device px): the background (a wipe, or the
   * trails' fade), the focus pre-pass and the points — at most `limit` of
   * them. Reads the engine's state (settings, travel, clock, cursor).
   */
  private drawScene(
    fbo: WebGLFramebuffer | null,
    w: number,
    h: number,
    pxScale: number,
    trails: boolean,
    limit: number,
  ): boolean {
    const prog = this.prog;
    const to = this.to;
    if (!prog || !to || this.lost) return false;
    const gl = this.gl;
    const s = this.settings;
    const u = prog.u;
    const gTo = this.gpuOf(to);
    const gFrom = this.from ? this.gpuOf(this.from) : gTo;
    if (!gTo || !gFrom) return false;
    this.updateViewProj();

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, w, h);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(prog.fade);
    gl.uniform3fv(u.fadeColor, this.bg);
    gl.uniform1f(u.fadeAlpha, trails ? TRAIL_FADE : 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // The swarm.
    gl.useProgram(prog.points);
    this.bindCloud(gFrom, 0, 1);
    this.bindCloud(gTo, 2, 3);
    gl.uniformMatrix4fv(u.uViewProj, false, this.viewProj);
    gl.uniform1f(u.uTime, this.time);
    gl.uniform1f(u.uT, this.travelT);
    gl.uniform1f(u.uDur, this.travelDur);
    gl.uniform1i(u.uTravel, TRAVEL_CODE[this.travel]);
    gl.uniform1f(u.uScatterA, this.from === null ? 1 : 0);
    gl.uniform1f(u.uDepth, s.depth);
    gl.uniform1f(u.uDrift, this.reduced ? 0 : s.drift);
    gl.uniform1f(u.uGather, s.gather);
    gl.uniform1f(u.uPointSize, s.pointSize * pxScale);
    const sp = this.springs;
    gl.uniform4f(
      u.uPointer,
      sp[SP.leadX * 2],
      sp[SP.leadY * 2],
      this.reduced ? 0 : Math.max(0, sp[SP.field * 2]),
      this.cssW / this.cssH,
    );
    gl.uniform2f(u.uPointerLag, sp[SP.lagX * 2], sp[SP.lagY * 2]);
    gl.uniform1f(u.uSplash, s.splash);
    gl.uniform1i(u.uColorMode, s.colorMode === "negative" ? 1 : s.colorMode === "white" ? 2 : 0);
    gl.uniform3fv(u.uLight, this.light);
    gl.uniform1f(u.uLightAmt, s.lightAmount);
    gl.uniform1f(u.uScan, s.scan ? this.scanY(to) : -9);
    gl.uniform1f(u.uMarks, s.marks ? 1 : 0);
    const focus = this.focus();
    gl.uniform1f(u.uFocus, focus);
    // One point's pitch in device px at w = 1: the cell, widened by the share
    // not drawn and (focused) the share Gather lets go, through the
    // projection (f · h / 2).
    const density = Math.max(0.01, s.density);
    const n = Math.max(1, Math.min(limit, this.count, Math.round(this.count * density)));
    const held = (n / this.count) * Math.max(0.1, 1 - (1 - s.gather) * (1 - 0.75 * focus) * focus);
    gl.uniform1f(u.uCellPx, (to.cell / Math.sqrt(held)) * (h / 2) / Math.tan(FOV / 2));
    if (focus > 0.001) {
      // Focus pre-pass: depth only, from each point's opaque core, pushed
      // toward the far plane by (1 − focus) — so occlusion fades in with the
      // focus instead of popping, and a loose glow never hides anything.
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.disable(gl.BLEND);
      gl.colorMask(false, false, false, false);
      gl.depthMask(true);
      gl.uniform1f(u.uDepthPass, 1);
      gl.drawArrays(gl.POINTS, 0, n);
      gl.colorMask(true, true, true, true);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
    }
    // Premultiplied over for every mode — the shader's alpha decides how
    // much a point adds (glow) or covers (focused).
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform1f(u.uDepthPass, 0);
    gl.drawArrays(gl.POINTS, 0, n);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disableVertexAttribArray(0);
    gl.disableVertexAttribArray(1);
    gl.disableVertexAttribArray(2);
    gl.disableVertexAttribArray(3);
    gl.disable(gl.BLEND);
    return true;
  }

  /** The scan band's world y: a sweep down the picture every ~8 s (still under reduced motion). */
  private scanY(to: PointCloud): number {
    if (this.reduced) return 0;
    const k = (this.time * 0.12) % 1;
    return to.halfH * 1.1 - k * to.halfH * 2.2;
  }

  // ── Trackers ──────────────────────────────────────────────────────

  private drawHud(ctx: CanvasRenderingContext2D, w: number, h: number, pxScale: number): void {
    const to = this.to;
    const s = this.settings;
    const n = this.trackerIdx.length;
    if (!to || n === 0) return;
    const m = this.viewProj;
    const scr = this.trackerScreen;
    const o = this.tmp;
    const relabel = this.frameNo % 8 === 0 || this.trackerLabels[0] === "";
    const focus = this.focus();
    for (let k = 0; k < n; k++) {
      const i = this.trackerIdx[k];
      const x = to.positions[i * 3];
      const y = to.positions[i * 3 + 1];
      const z = to.positions[i * 3 + 2] * s.depth;
      restOffset(x, y, i, this.time, this.reduced ? 0 : s.drift, s.gather, focus, o);
      const px = x + o[0];
      const py = y + o[1];
      const pz = z + o[2];
      const cw = m[3] * px + m[7] * py + m[11] * pz + m[15];
      if (cw <= 0.01) {
        scr[k * 3 + 2] = 0;
        continue;
      }
      scr[k * 3] = ((m[0] * px + m[4] * py + m[8] * pz + m[12]) / cw) * 0.5 * w + 0.5 * w;
      scr[k * 3 + 1] = (0.5 - ((m[1] * px + m[5] * py + m[9] * pz + m[13]) / cw) * 0.5) * h;
      scr[k * 3 + 2] = 1;
      if (relabel) {
        const f = (v: number) => (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(2);
        this.trackerLabels[k] = `${String(k + 1).padStart(2, "0")}  ${f(px)} ${f(py)} ${f(pz)}`;
      }
    }

    ctx.save();
    ctx.strokeStyle = this.hudColor;
    ctx.fillStyle = this.hudColor;
    ctx.lineWidth = Math.max(1, pxScale);
    if (s.links) {
      ctx.globalAlpha = this.hudAlpha * 0.4;
      ctx.beginPath();
      for (let k = 0; k < n; k++) {
        const a = k;
        const b = (k + 1) % n;
        const c = (k + 3) % n;
        if (!scr[a * 3 + 2]) continue;
        if (scr[b * 3 + 2]) {
          ctx.moveTo(scr[a * 3], scr[a * 3 + 1]);
          ctx.lineTo(scr[b * 3], scr[b * 3 + 1]);
        }
        if (k % 2 === 0 && scr[c * 3 + 2]) {
          ctx.moveTo(scr[a * 3], scr[a * 3 + 1]);
          ctx.lineTo(scr[c * 3], scr[c * 3 + 1]);
        }
      }
      ctx.stroke();
    }
    if (s.track) {
      const r = 8 * pxScale;
      const l = 4 * pxScale;
      ctx.globalAlpha = this.hudAlpha * 0.9;
      ctx.beginPath();
      for (let k = 0; k < n; k++) {
        if (!scr[k * 3 + 2]) continue;
        const x = scr[k * 3];
        const y = scr[k * 3 + 1];
        ctx.moveTo(x - r, y - r + l);
        ctx.lineTo(x - r, y - r);
        ctx.lineTo(x - r + l, y - r);
        ctx.moveTo(x + r - l, y - r);
        ctx.lineTo(x + r, y - r);
        ctx.lineTo(x + r, y - r + l);
        ctx.moveTo(x + r, y + r - l);
        ctx.lineTo(x + r, y + r);
        ctx.lineTo(x + r - l, y + r);
        ctx.moveTo(x - r + l, y + r);
        ctx.lineTo(x - r, y + r);
        ctx.lineTo(x - r, y + r - l);
      }
      ctx.stroke();
      ctx.globalAlpha = this.hudAlpha * 0.75;
      ctx.font = `${Math.round(9.5 * pxScale)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textBaseline = "middle";
      for (let k = 0; k < n; k++) {
        if (!scr[k * 3 + 2]) continue;
        // Labels on the right third read leftward, so they stay in the frame.
        const right = scr[k * 3] > w * 0.66;
        ctx.textAlign = right ? "right" : "left";
        const lx = right ? scr[k * 3] - r - 4 * pxScale : scr[k * 3] + r + 4 * pxScale;
        ctx.fillText(this.trackerLabels[k], lx, scr[k * 3 + 1] - r);
      }
    }
    ctx.restore();
  }
}

