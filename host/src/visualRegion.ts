import { createHash } from "node:crypto";
import sharp from "sharp";
import {
  edgePoint, layoutObjects, placedBounds, ringCenter,
  type CanvasObject, type ObjectGeometry, type PlacedObject, type TutorVisualRegion,
} from "@learnt/protocol";
import { plainProse } from "@learnt/protocol/markdown";
import type { AssetStore } from "./assets.ts";

const RENDER_VERSION = 2;
const DEFAULT_RENDER = { maxSide: 1280, padding: 32, background: "#fffdf8" };
const RING_COLORS = ["#266377", "#88532a", "#685296"];

export function needsVisualRegion(text: string, selected: CanvasObject | null): boolean {
  if (selected && (selected.kind !== "text" || selected.anchorId)) return true;
  // A reference to the learner's existing diagram is distinct from a
  // general question about the same subject.
  return /\b(?:this|that|these|those|my|our|the (?:current|visible)) (?:canvas|diagram|drawing|sketch|rings?|arrows?|annotations?|layout|board)\b/iu.test(text)
    || (/\b(?:on|in|across|within) the (?:canvas|diagram|drawing|sketch)\b/iu.test(text)
      && /\b(?:where|above|below|between|inside|outside|overlap\w*|intersect\w*|cross\w*|position\w*|point\w*)\b/iu.test(text));
}

function intersects(a: ObjectGeometry, b: ObjectGeometry) {
  return a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y;
}

function union(boxes: ObjectGeometry[], padding: number): ObjectGeometry {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const box of boxes) {
    x = Math.min(x, box.x);
    y = Math.min(y, box.y);
    right = Math.max(right, box.x + box.width);
    bottom = Math.max(bottom, box.y + box.height);
  }
  return { x: x - padding, y: y - padding, width: right - x + padding * 2, height: bottom - y + padding * 2 };
}

function inkBounds(o: PlacedObject): ObjectGeometry {
  const box = placedBounds(o);
  // Strokes, tethers, and labels above photos or pins can extend beyond the box.
  return union([box], 20);
}

interface RenderPlan {
  region: TutorVisualRegion;
  objects: PlacedObject[];
  anchors: Map<string, PlacedObject>;
  ringColors: Map<string, string>;
  markNames: Map<string, string>;
  ringLabels: Map<string, PlacedObject>;
  parameters: typeof DEFAULT_RENDER;
}

export class VisualRegionCache {
  private readonly images = new Map<string, Promise<Buffer>>();

  plan(lessonId: string, scene: readonly CanvasObject[], selectedId?: string, parameters = DEFAULT_RENDER): RenderPlan | undefined {
    const objects = layoutObjects(scene.filter((o) => o.lessonId === lessonId && !o.deleted));
    const selected = objects.find((object) => object.id === selectedId);
    if (selectedId && !selected) return;
    const focusId = selected?.anchorId ?? selectedId;
    const diagrams = focusId ? [] : objects.filter((o) => o.kind !== "text" || o.anchorId);
    const focus = focusId ? objects.filter((o) => o.id === focusId || o.anchorId === focusId) : diagrams.length ? diagrams : objects;
    if (!focus.length) return;
    const bounds = union(focus.map(inkBounds), parameters.padding);
    const byId = new Map(objects.map((object) => [object.id, object]));
    const ringLabels = new Map<string, PlacedObject>();
    const nearby = objects.filter((object) => {
      const anchor = object.anchorId ? byId.get(object.anchorId) : undefined;
      if (anchor?.kind === "ring" && !ringLabels.has(anchor.id)) ringLabels.set(anchor.id, object);
      if (intersects(inkBounds(object), bounds)) return true;
      if (!anchor || object.transcription) return false;
      const [a, b] = tetherEnds(object, anchor);
      // Project onto the segment normal as well as the rectangle axes.
      const dx = b.x - a.x, dy = b.y - a.y;
      const offset = dy * (bounds.x + bounds.width / 2 - a.x) - dx * (bounds.y + bounds.height / 2 - a.y);
      return intersects(placedBounds({ ...object, ends: [a, b] }), bounds)
        && Math.abs(offset) <= (Math.abs(dy) * bounds.width + Math.abs(dx) * bounds.height) / 2;
    });
    const ringColors = new Map(objects.filter((o) => o.kind === "ring").map((o, i) => [o.id, RING_COLORS[i % RING_COLORS.length]!]));
    const markNames = new Map(objects.filter((o) => o.kind === "mark").map((o, i) => [o.id, `P${i + 1}`]));
    // An anchor or arrow endpoint can determine pixels from outside the crop.
    const dependencies = new Set(nearby.flatMap((o) => [o.id, o.anchorId, o.fromId, o.toId]));
    for (const object of nearby) dependencies.add(ringLabels.get(object.id)?.id);
    for (const object of objects) {
      if (dependencies.has(object.id) && object.anchorId) dependencies.add(object.anchorId);
    }
    const anchors = new Map(objects.filter((o) => dependencies.has(o.id)).map((o) => [o.id, o]));
    const revisions = objects.filter((o) => dependencies.has(o.id)).map(({ id, revision }) => ({ id, revision }));
    const id = createHash("sha256").update(JSON.stringify({
      lessonId, bounds, parameters, version: RENDER_VERSION, revisions,
      style: nearby.map((o) => ringColors.get(o.id) ?? markNames.get(o.id)),
    })).digest("hex");
    return { region: { id, bounds, objects: nearby.map(({ id, revision }) => ({ objectId: id, revision })) }, objects: nearby, anchors, ringColors, markNames, ringLabels, parameters };
  }

  image(plan: RenderPlan, assets: AssetStore | null): Promise<Buffer> {
    const { id } = plan.region;
    const existing = this.images.get(id);
    if (existing) {
      this.images.delete(id);
      this.images.set(id, existing);
      return existing;
    }
    const image = render(plan, assets).catch((error: unknown) => {
      if (this.images.get(id) === image) this.images.delete(id);
      throw error;
    });
    this.images.set(id, image);
    if (this.images.size > 16) this.images.delete(this.images.keys().next().value!);
    return image;
  }
}

function escapeXml(text: string) {
  return text.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function label(o: PlacedObject) {
  const content = o.author === "tutor" || o.createdBy === "tutor" || o.sourceMessageId ? plainProse(o.text) : o.text;
  const maxChars = Math.max(4, Math.floor((o.width - 16) / 8));
  const lines = content.split(/\r?\n/u).flatMap((line) => {
    const characters = [...line];
    const wrapped: string[] = [];
    while (characters.length > maxChars) {
      const index = characters.lastIndexOf(" ", maxChars);
      wrapped.push(characters.splice(0, index > 0 ? index + 1 : maxChars).join("").trimEnd());
    }
    return [...wrapped, characters.join("")];
  });
  return `<svg x="${o.x}" y="${o.y}" width="${o.width}" height="${o.height}" overflow="hidden"><text x="8" y="17">${lines
    .slice(0, Math.ceil(o.height / 16)).map((line, i) => `<tspan x="8" dy="${i ? 16 : 0}">${escapeXml(line)}</tspan>`).join("")}</text></svg>`;
}

async function art(o: PlacedObject, plan: RenderPlan, assets: AssetStore | null): Promise<string> {
  const { x, y, width, height } = o;
  const { x: cx, y: cy } = ringCenter(o);
  const ink = o.author === "tutor" || o.createdBy === "tutor" ? "#53418a" : "#263943";
  const box = `x="${x}" y="${y}" width="${width}" height="${height}"`;
  const outline = `stroke="${ink}" stroke-width="2"`;
  switch (o.kind) {
    case "text": {
      const anchor = o.anchorId && !o.transcription ? plan.anchors.get(o.anchorId) : undefined;
      const tether = anchor ? labelTether(o, anchor) : "";
      return `${tether}<rect ${box} rx="6" fill="${o.anchorId ? "#fff0c9" : "#f8f4e9"}" ${outline}/>${label(o)}`;
    }
    case "rect":
      return `<rect ${box} rx="8" fill="#e7eff1" ${outline}/>${label(o)}`;
    case "ellipse":
      return `<ellipse cx="${cx}" cy="${cy}" rx="${width / 2}" ry="${height / 2}" fill="#e7eff1" ${outline}/>${label(o)}`;
    case "ring": {
      const color = plan.ringColors.get(o.id);
      const label = plan.ringLabels.get(o.id);
      const edge = edgePoint(o, label ? ringCenter(label) : { x, y });
      return `<circle cx="${cx}" cy="${cy}" r="${width / 2}" fill="none" stroke="${color}" stroke-width="2.5"/>`
        + `<path d="M ${cx} ${cy} L ${edge.x} ${edge.y}" stroke="${color}" stroke-dasharray="5 4"/>`
        + `<circle cx="${cx}" cy="${cy}" r="5" fill="${color}"/><text x="${cx}" y="${cy + 21}" text-anchor="middle">${escapeXml(plainProse(o.text))}</text>`;
    }
    case "pen":
      return `<polyline points="${o.points?.map((p) => `${x + p.x},${y + p.y}`).join(" ") ?? ""}" fill="none" ${outline} stroke-linecap="round" stroke-linejoin="round"/>`;
    case "arrow":
      if (!o.ends) return "";
      return `<line x1="${o.ends[0].x}" y1="${o.ends[0].y}" x2="${o.ends[1].x}" y2="${o.ends[1].y}" ${outline} marker-end="url(#arrow)"/>`;
    case "mark":
      return `<circle cx="${cx}" cy="${cy}" r="${width / 2}" fill="#fff0c9" ${outline}/>`
        + `<path d="M ${cx - 4} ${cy - 4} l 8 8 m -8 0 l 8 -8" ${outline}/>`
        + `<text x="${cx}" y="${y - 5}" text-anchor="middle">${plan.markNames.get(o.id)} ${escapeXml(o.text)}</text>`;
    case "image": {
      const photo = o.assetHash && assets ? await assets.preview(assets.get(o.assetHash), 960) : null;
      return (photo ? `<image ${box} xlink:href="data:${photo.mimeType};base64,${photo.data}"/>` : `<rect ${box} rx="4" fill="#f8f4e9" ${outline}/>`)
        + `<text x="${x}" y="${y - 8}">${escapeXml(o.text || "Photo")}</text>`;
    }
    case "chess": {
      const cells = o.chess?.fen.split(" ")[0]?.replace(/[1-8]/g, (n) => ".".repeat(Number(n))).replaceAll("/", "") ?? "";
      const size = Math.min(width, height) / 8;
      return [...cells].map((piece, i) => {
        const col = i % 8;
        const row = Math.floor(i / 8);
        const px = x + col * size;
        const py = y + row * size;
        const fill = (col + row) % 2 ? "#829981" : "#e7e7d0";
        const names = "kqrbnpKQRBNP";
        const glyph = "♚♛♜♝♞♟♔♕♖♗♘♙"[names.indexOf(piece)] ?? "";
        return `<rect x="${px}" y="${py}" width="${size}" height="${size}" fill="${fill}"/><text x="${px + size / 2}" y="${py + size * 0.8}" text-anchor="middle" font-size="${size * 0.8}">${glyph}</text>`;
      }).join("");
    }
  }
}

function tetherEnds(label: PlacedObject, anchor: PlacedObject) {
  const a = edgePoint(anchor, ringCenter(label));
  const b = edgePoint({ ...label, kind: "rect" }, ringCenter(anchor));
  return [a, b] as const;
}

function labelTether(label: PlacedObject, anchor: PlacedObject) {
  const [a, b] = tetherEnds(label, anchor);
  if (Math.hypot(a.x - b.x, a.y - b.y) < 6) return "";
  return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#63727a" stroke-dasharray="4 3"/>`;
}

async function render(plan: RenderPlan, assets: AssetStore | null) {
  const { x, y, width, height } = plan.region.bounds;
  const { maxSide, background } = plan.parameters;
  const scale = Math.min(2, maxSide / Math.max(width, height));
  const order = (o: PlacedObject) => o.kind === "mark" ? 2 : o.anchorId ? 1 : 0;
  const ordered = [...plan.objects].sort((a, b) => order(a) - order(b));
  const layers: string[] = [];
  // Each photo preview opens a decoder. Limit in-flight work per crop.
  for (const object of ordered) layers.push(await art(object, plan, assets));
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
    width="${Math.max(1, Math.round(width * scale))}" height="${Math.max(1, Math.round(height * scale))}"
    viewBox="${x} ${y} ${width} ${height}" font-family="sans-serif" font-size="14" fill="#17252c">
    <defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto">
    <path d="M 0 1 L 10 5 L 0 9 z" fill="#263943"/></marker></defs>
    <rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${escapeXml(background)}"/>${layers.join("")}</svg>`)).png().toBuffer();
}
