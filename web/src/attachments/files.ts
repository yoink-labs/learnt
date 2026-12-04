import { MAX_ATTACHMENT_PAGES, type AttachmentSource } from "@learnt/protocol";
import { validatePhotoSize } from "../canvas/photoImport.ts";

export interface PickedFile extends AttachmentSource {
  file: File;
}

export function attachmentSource(): AttachmentSource["source"] {
  if (new URLSearchParams(location.search).has("mac")) return "mac";
  return window.matchMedia("(max-width: 700px)").matches ? "phone" : "web";
}

export function isPdf(file: Pick<File, "name" | "type">) {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

export function pickedFile(file: File, page?: number): PickedFile {
  validatePhotoSize(file);
  const name = Array.from(file.name.trim()).slice(0, 240).join("") || "Photo";
  return { file, name, source: attachmentSource(), ...(page === undefined ? {} : { page }) };
}

export function pageRange(value: string, count: number): number[] | null {
  const pages = new Set<number>();
  for (const item of value.split(",")) {
    const m = /^(\d+)\s*(?:[-–]\s*(\d+))?$/.exec(item.trim());
    if (!m) return null;
    const first = Number(m[1]);
    const last = Number(m[2] ?? m[1]);
    if (first < 1 || last < first || last > count || last > MAX_ATTACHMENT_PAGES) return null;
    for (let page = first; page <= last; page++) pages.add(page);
  }
  return [...pages].sort((a, b) => a - b);
}
