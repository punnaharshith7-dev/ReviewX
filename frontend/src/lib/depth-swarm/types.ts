/**
 * Depth Swarm — the settings model shared by the engine, the presets and the
 * copyable prompt. Pure types, no DOM.
 */

/** Where a picture's depth comes from. */
export type DepthSource = "model" | "luma";

/** How the cloud travels to the next picture. */
export type SwarmTravel = "swarm" | "melt";

/** How the points take the picture's colour. */
export type SwarmColorMode = "true" | "negative" | "white";

export interface DepthSwarmSettings {
  /** "model": an AI depth model in the browser; "luma": brightness as depth. */
  depthSource: DepthSource;
  /** 0‥1 — how far the points wander around their home. */
  drift: number;
  /** 0‥1 — how hard the cursor throws the points. */
  splash: number;
  /** 0‥1 — 1 holds every point on the picture, lower lets a loose cloud hang off it. */
  gather: number;
  /** 0‥2 — the depth relief (0 = flat). */
  depth: number;
  /** CSS px per point. */
  pointSize: number;
  /** 0.1‥1 — the share of the cloud drawn. */
  density: number;
  /** 0‥1 — how cleanly the landed picture reads: 1 = the points close up
   *  into the picture (cover their cell, full colour, calm); 0 = a loose
   *  glowing stipple. Flights stay loose either way. */
  sharpness: number;
  /** Draw layers. */
  track: boolean;
  links: boolean;
  scan: boolean;
  trails: boolean;
  marks: boolean;
  /** How many points the trackers follow. */
  trackers: number;
  travel: SwarmTravel;
  /** Seconds a travel takes. */
  travelTime: number;
  /** Turn the page on its own every `hold` seconds. */
  autoplay: boolean;
  hold: number;
  colorMode: SwarmColorMode;
  /** The light colour (`#rrggbb`) and how much of it tints the points. */
  light: string;
  lightAmount: number;
  /** The canvas background (`#rrggbb`). */
  background: string;
  /** 0‥1 — the slow camera turn that lets the depth read. */
  turn: number;
}

/** A depth map: `width × height` values in 0‥1, 1 = nearest. */
export interface DepthMap {
  width: number;
  height: number;
  data: Float32Array;
}

/** RGBA pixels (row-major, top row first). */
export interface PixelImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}
