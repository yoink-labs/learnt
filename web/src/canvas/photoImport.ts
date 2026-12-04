import { MAX_IMAGE_BYTES, WORLD_LIMIT, type ImageAsset, type Point } from "@learnt/protocol";

export const PHOTO_TYPES = "image/png,image/jpeg,image/webp,image/heic,image/heif,.heic,.heif";

/** Only consume file pastes on the canvas. Text entry and editable math keep
 * their native paste behavior even when the clipboard also includes a file. */
export function pastedPhotos(data: Pick<DataTransfer, "files" | "items">, editing: boolean): File[] {
  if (editing) return [];
  const image = (file: File) => file.type.startsWith("image/") || /\.(png|jpe?g|webp|hei[cf])$/i.test(file.name);
  const files = Array.from(data.files).filter(image);
  if (files.length) return files;
  return Array.from(data.items).flatMap((item) => {
    const file = item.kind === "file" ? item.getAsFile() : null;
    return file && image(file) ? [file] : [];
  });
}

export function hasFileDrop(data: Pick<DataTransfer, "types">): boolean {
  return Array.from(data.types).includes("Files");
}

export function validatePhotoSize(file: Pick<File, "size">): void {
  if (file.size > MAX_IMAGE_BYTES) throw new Error("Choose an image up to 12 MB.");
}

export function photoBox(asset: ImageAsset, position: Point) {
  const scale = Math.min(300 / asset.width, 390 / asset.height);
  const clamp = (n: number) => Math.max(-WORLD_LIMIT, Math.min(WORLD_LIMIT, Math.round(n)));
  return {
    x: clamp(position.x), y: clamp(position.y),
    width: Math.max(1, Math.round(asset.width * scale)),
    height: Math.max(1, Math.round(asset.height * scale)),
  };
}
