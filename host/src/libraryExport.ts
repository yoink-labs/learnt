import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { ZipFile } from "yazl";
import { layoutObjects, placedBounds, type CanvasObject } from "@learnt/protocol";
import { lessonAssets } from "./lessonAssets.ts";
import { CommandRejected, type Store } from "./store.ts";

const xml = (text: string) => text.replace(/[&<>"']/g, (ch) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
})[ch]!);
const singleLine = (text: string) => text.replace(/\s+/g, " ").trim();
const markdownLabel = (name: string) => singleLine(name).replace(/[\\\[\]]/g, "\\$&");

function canvasSvg(objects: CanvasObject[], image: (hash: string) => string): string {
  const placed = layoutObjects(objects);
  const frame = placed.map(placedBounds);
  const left = Math.min(0, ...frame.map(({ x }) => x)) - 12;
  const top = Math.min(0, ...frame.map(({ y }) => y)) - 12;
  const right = Math.max(0, ...frame.map(({ x, width }) => x + width)) + 12;
  const bottom = Math.max(0, ...frame.map(({ y, height }) => y + height)) + 12;
  const content = placed.map((obj) => {
    const { x, y, width, height, text, kind } = obj;
    const box = `x="${x}" y="${y}" width="${width}" height="${height}"`;
    let shape = "";
    if (kind === "image" && obj.assetHash) shape = `<image ${box} href="../${image(obj.assetHash)}"/>`;
    else if (kind === "ellipse" || kind === "ring") shape = `<ellipse cx="${x + width / 2}" cy="${y + height / 2}" rx="${width / 2}" ry="${height / 2}"/>`;
    else if (kind === "rect" || kind === "chess") shape = `<rect ${box}/>`;
    else if (obj.ends) {
      const [a, b] = obj.ends;
      shape = `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" marker-end="url(#arrow)"/>`;
    } else if (kind === "pen") {
      shape = `<polyline points="${obj.points?.map((p) => `${x + p.x},${y + p.y}`).join(" ") ?? ""}"/>`;
    } else if (kind === "mark") {
      shape = `<circle cx="${x + width / 2}" cy="${y + height / 2}" r="3" fill="#222"/>`;
    }
    const label = kind === "chess" ? [text, obj.chess?.fen].filter(Boolean).join("\n") : text;
    const lines = label.split("\n").filter(Boolean).map((line, i) =>
      `<text x="${x + 4}" y="${y + 15 + i * 16}" fill="#222" stroke="none">${xml(line)}</text>`).join("");
    return shape + lines;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${left} ${top} ${right - left} ${bottom - top}">
<defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0 8 4 0 8Z" fill="#222"/></marker></defs>
<g fill="none" stroke="#222" stroke-width="1.5" font-family="sans-serif" font-size="13">${content.join("\n")}</g></svg>`;
}

export async function sendLibraryExport(store: Store, dataDir: string, res: ServerResponse) {
  const zip = new ZipFile();
  const assetFiles = new Map<string, { name: string; source: string }>();
  const image = (hash: string) => {
    const existing = assetFiles.get(hash);
    if (existing) return existing.name;
    const asset = store.db.get("SELECT mime, size FROM assets WHERE hash = ?", hash);
    const source = join(dataDir, "assets", hash);
    if (!/^[a-f0-9]{64}$/.test(hash) || !asset || statSync(source, { throwIfNoEntry: false })?.size !== asset.size) {
      throw new CommandRejected("asset_missing", "A referenced image is missing. Restore the image before exporting.", 409);
    }
    const name = `assets/${hash}.${String(asset.mime).split("/")[1]}`;
    assetFiles.set(hash, { source, name });
    return name;
  };
  const index = ["# Learnt library", "", "This export includes current lesson text, notebook passages, canvas diagrams and attached images.", ""];
  const lessons = store.db.all("SELECT id FROM lessons ORDER BY created_at, id");
  for (const [position, row] of lessons.entries()) {
    const { lesson, messages, notebook, objects } = store.snapshot(String(row.id));
    const filename = `lesson-${position + 1}`;
    index.push(`- [${markdownLabel(lesson.title)}](lessons/${filename}.md)`);
    const lines = [`# ${singleLine(lesson.title)}`, ""];
    if (objects.length) {
      zip.addBuffer(Buffer.from(canvasSvg(objects, image)), `lessons/${filename}.svg`);
      lines.push(`[Open the canvas diagram](${filename}.svg)`, "");
    }
    const attachments = lessonAssets(store, lesson.id);
    if (attachments.length) {
      lines.push("## Lesson assets", "");
      for (const attachment of attachments) {
        lines.push(`- [${markdownLabel(attachment.name)}](../${image(attachment.hash)})`);
      }
      lines.push("");
    }
    for (const page of notebook ?? []) {
      lines.push(`## ${singleLine(page.title)}`, "");
      for (const block of page.blocks) {
        if (block.kind === "passage") lines.push(block.text, "");
        else if (objects.length) lines.push(`[Open the lesson canvas](${filename}.svg)`, "");
      }
    }
    for (const message of messages) {
      lines.push(`## ${message.author === "learner" ? "Learner" : "Tutor"} · ${message.createdAt}`, "", message.text, "");
      for (const attachment of message.attachments ?? []) {
        lines.push(`![${markdownLabel(attachment.name)}](../${image(attachment.hash)})`, "");
      }
    }
    zip.addBuffer(Buffer.from(lines.join("\n")), `lessons/${filename}.md`);
  }
  zip.addBuffer(Buffer.from(index.join("\n")), "README.md");
  res.writeHead(200, {
    "content-type": "application/zip", "content-disposition": 'attachment; filename="learnt-library.zip"',
    "cache-control": "no-store",
  });
  const sent = pipeline(zip.outputStream, res);
  zip.on("error", (failure) => res.destroy(failure));
  for (const { source, name } of assetFiles.values()) zip.addFile(source, name, { compress: false });
  zip.end();
  await sent;
}
