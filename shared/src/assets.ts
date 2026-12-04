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
