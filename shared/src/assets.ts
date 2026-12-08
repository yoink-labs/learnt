import { WORLD_LIMIT } from "./canvas.ts";

/** Limits shared by the upload UI and host. The host always validates the bytes. */
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

export interface ImageAsset {
  hash: string;
  mime: "image/png" | "image/jpeg" | "image/webp";
  size: number;
  width: number;
  height: number;
  createdAt: string;
}

export const MAX_ATTACHMENT_PAGES = 30;
export const MAX_ASSET_CAPTION = 500;

export interface AttachmentSource {
  name: string;
  source: "web" | "phone" | "mac" | "unknown";
  page?: number;
}

export interface Attachment extends AttachmentSource {
  hash: string;
}

/** An exact page from the PDF source that informed a saved tutor reply. */
export type PdfCitation = Pick<Attachment, "hash" | "name"> & { page: number };

export type AssetReference = {
  id: string;
  label: string;
} & ({
  kind: "message" | "canvas" | "history" | "attempt" | "notebook" | "card";
  sequence?: number;
} | {
  kind: "assessment";
  runId: string;
});

export interface LessonAsset extends ImageAsset, AttachmentSource {
  addedAt: string;
  caption: string;
  references: AssetReference[];
  /** The delete confirmation applies only to the set of references it displayed. */
  confirmation: string;
}

export function photoBox(asset: Pick<ImageAsset, "width" | "height">, position: { x: number; y: number }) {
  const scale = Math.min(300 / asset.width, 390 / asset.height);
  const clamp = (coordinate: number) => Math.max(-WORLD_LIMIT, Math.min(WORLD_LIMIT, Math.round(coordinate)));
  return {
    x: clamp(position.x), y: clamp(position.y),
    width: Math.max(1, Math.round(asset.width * scale)),
    height: Math.max(1, Math.round(asset.height * scale)),
  };
}
