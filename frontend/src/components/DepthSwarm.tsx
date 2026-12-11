"use client";

import React from "react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { DepthSwarmEngine, DepthSwarmStatus } from "../lib/depth-swarm/engine";
import type { DepthSwarmSettings } from "../lib/depth-swarm/types";
import { SETTINGS } from "./DepthSwarm.settings";

/**
 * Up to four pictures as 3D particle clouds. The box fills its parent (give
 * the parent a size); the engine appends its canvas + tracker overlay. The
 * engine (WebGL2; onnxruntime-web in a worker for the depth model) is
 * imported on mount, so none of it runs during SSR. Space / → turns the page.
 */
export default function DepthSwarm({
  pictures,
  settings,
  className,
  style,
  onStatus,
  onEngine,
}: {
  /** 1‥4 same-origin or CORS-enabled image URLs (the engine reads their pixels). */
  pictures: string[];
  settings?: Partial<DepthSwarmSettings>;
  className?: string;
  style?: CSSProperties;
  /** The depth model's state: `downloading` with `progress` 0‥1, then
   *  model / fallback — show a progress line if you like. */
  onStatus?: (status: DepthSwarmStatus) => void;
  /** The engine once it is up (null on unmount): `next()` for your own Next
   *  button, `capture(2)` → a PNG data URL. */
  onEngine?: (engine: DepthSwarmEngine | null) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<DepthSwarmEngine | null>(null);
  const [ready, setReady] = useState(false);
  // Stable keys, so new objects with the same values are no-ops.
  const lookKey = JSON.stringify({ ...SETTINGS, ...settings });
  const picturesKey = JSON.stringify(pictures.slice(0, 4));
  const statusRef = useRef(onStatus);
  useEffect(() => {
    statusRef.current = onStatus;
  });
  const engineCbRef = useRef(onEngine);
  useEffect(() => {
    engineCbRef.current = onEngine;
  });

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    let cancelled = false;
    void import("../lib/depth-swarm/engine").then(({ DepthSwarmEngine }) => {
      if (cancelled) return;
      const look = JSON.parse(lookKey) as DepthSwarmSettings;
      engineRef.current = new DepthSwarmEngine(box, { settings: look, onStatus: (st) => statusRef.current?.(st) });
      engineCbRef.current?.(engineRef.current);
      setReady(true);
    });
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(el.tagName))) return;
      if (e.code === "Space" || e.key === "ArrowRight") {
        e.preventDefault();
        engineRef.current?.next();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      cancelled = true;
      window.removeEventListener("keydown", onKey);
      if (engineRef.current) engineCbRef.current?.(null);
      engineRef.current?.destroy();
      engineRef.current = null;
    };
    // The engine is created once; later settings flow in below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (ready) engineRef.current?.setSettings(JSON.parse(lookKey) as DepthSwarmSettings);
  }, [ready, lookKey]);

  useEffect(() => {
    if (ready) void engineRef.current?.setPictures(JSON.parse(picturesKey) as string[]);
  }, [ready, picturesKey]);

  return (
    <div
      ref={boxRef}
      className={className}
      style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden", touchAction: "pan-y", ...style }}
    />
  );
}
