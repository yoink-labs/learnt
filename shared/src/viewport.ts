/** Viewport math in world coordinates, shared by web and the native canvas. */
import { WORLD_LIMIT, ZOOM_MAX, ZOOM_MIN, type ObjectGeometry, type Viewport } from "./canvas.ts";

export interface Point {
  x: number;
  y: number;
}

export const DEFAULT_VIEWPORT: Viewport = { x: -80, y: -60, zoom: 1 };

export const clampZoom = (zoom: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
const clampWorld = (v: number) => Math.min(WORLD_LIMIT, Math.max(-WORLD_LIMIT, v));

export function screenToWorld(v: Viewport, p: Point): Point {
  return { x: v.x + p.x / v.zoom, y: v.y + p.y / v.zoom };
}

export function worldToScreen(v: Viewport, p: Point): Point {
  return { x: (p.x - v.x) * v.zoom, y: (p.y - v.y) * v.zoom };
}

/** Pan by a screen-space delta (drag or trackpad scroll). */
export function panBy(v: Viewport, dx: number, dy: number): Viewport {
  return { ...v, x: clampWorld(v.x - dx / v.zoom), y: clampWorld(v.y - dy / v.zoom) };
}

/** Zoom by `factor`, keeping the world point under screen point `at` fixed. */
export function zoomAt(v: Viewport, factor: number, at: Point): Viewport {
  const zoom = clampZoom(v.zoom * factor);
  const anchor = screenToWorld(v, at);
  return { zoom, x: clampWorld(anchor.x - at.x / zoom), y: clampWorld(anchor.y - at.y / zoom) };
}

/** Center the viewport on a world rectangle without changing zoom. */
export function centerOn(v: Viewport, box: ObjectGeometry, screen: { width: number; height: number }): Viewport {
  return {
    ...v,
    x: clampWorld(box.x + box.width / 2 - screen.width / 2 / v.zoom),
    y: clampWorld(box.y + box.height / 2 - screen.height / 2 / v.zoom),
  };
}

/** A valid viewport or null (e.g. from storage). */
export function sanitizeViewport(v: unknown): Viewport | null {
  if (!v || typeof v !== "object") return null;
  const { x, y, zoom } = v as Record<string, unknown>;
  if (![x, y, zoom].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  return { x: clampWorld(x as number), y: clampWorld(y as number), zoom: clampZoom(zoom as number) };
}
