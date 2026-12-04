import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import sharp from "sharp";
import { MAX_IMAGE_BYTES, type ImageAsset } from "@learnt/protocol";
import { utcnow, type Database } from "./db.ts";
import { CommandRejected } from "./store.ts";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PIXELS = 24_000_000;
const formats = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" } as const;
const tooLarge = () => new CommandRejected("image_too_large", "Choose an image up to 12 MB.", 413);

/** The body contains bytes only. The browser's declared type is advisory. */
export async function readImage(req: IncomingMessage): Promise<Buffer> {
  if (Number(req.headers["content-length"]) > MAX_IMAGE_BYTES) {
    req.resume();
    throw tooLarge();
  }
  const chunks: Buffer[] = [];
  let size = 0;
  // Leave the socket alive long enough to send a useful 413 for chunked uploads.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_IMAGE_BYTES) {
      req.resume();
      throw tooLarge();
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function hashImage(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export class AssetStore {
  private readonly directory: string;
  private readonly previews = new Map<string, Promise<{ data: string; mimeType: string }>>();

  constructor(readonly db: Database, dataDir: string) {
    this.directory = join(dataDir, "assets");
  }

  get(hash: string): ImageAsset {
    const row = /^[a-f0-9]{64}$/.test(hash) && this.db.get("SELECT * FROM assets WHERE hash = ?", hash);
    if (!row) throw new CommandRejected("not_found", "Image asset not found.", 404);
    return { hash, mime: row.mime as ImageAsset["mime"], size: Number(row.size), width: Number(row.width),
      height: Number(row.height), createdAt: String(row.created_at) };
  }

  bytes(asset: ImageAsset): Buffer {
    return readFileSync(join(this.directory, asset.hash));
  }

  /** Cache a bounded vision payload by the immutable source hash for this host run. */
  preview(asset: ImageAsset): Promise<{ data: string; mimeType: string }> {
    const existing = this.previews.get(asset.hash);
    if (existing) return existing;
    const pending = sharp(this.bytes(asset), { limitInputPixels: MAX_PIXELS })
      .resize({ width: 1800, height: 1800, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" }).jpeg({ quality: 88 }).toBuffer()
      .then((buffer) => ({ data: buffer.toString("base64"), mimeType: "image/jpeg" }))
      .catch((error) => {
        if (this.previews.get(asset.hash) === pending) this.previews.delete(asset.hash);
        throw error;
      });
    this.previews.set(asset.hash, pending);
    if (this.previews.size > 8) this.previews.delete(this.previews.keys().next().value!);
    return pending;
  }

  async import(bytes: Buffer, declaredType = ""): Promise<ImageAsset> {
    if (bytes.length > MAX_IMAGE_BYTES) throw tooLarge();
    // Detect HEIF even when the browser did not recognize its type.
    const brand = bytes.subarray(8, 12).toString("ascii");
    if (/^image\/hei[cf](?:-sequence)?(?:$|;)/i.test(declaredType)
      || (bytes.subarray(4, 8).toString("ascii") === "ftyp" && /^(hei[cmsx]|hev[cmsx]|mif1|msf1)$/.test(brand))) {
      throw new CommandRejected("unsupported_image", "Export the HEIC photo as JPEG or PNG and try again.", 415);
    }
    const png = bytes.subarray(0, 8).equals(PNG_SIGNATURE);
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const webp = bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
    const format = png ? "png" : jpeg ? "jpeg" : webp ? "webp" : null;
    const invalid = () => new CommandRejected("unsupported_image", "Choose a valid still PNG, JPEG, or WebP image up to 24 megapixels.", 415);
    if (!format) throw invalid();
    let mime: ImageAsset["mime"];
    let width: number;
    let height: number;
    try {
      const image = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: "warning" });
      const meta = await image.metadata();
      if (meta.format !== format || !meta.width || !meta.height || (meta.pages ?? 1) > 1) {
        throw new Error("unsupported image");
      }
      mime = formats[format];
      width = meta.width;
      height = meta.height;
      // Preserve clean originals byte for byte. Strip metadata (including GPS)
      // from tagged images and apply their orientation to the saved pixels.
      if (meta.exif || meta.xmp || meta.iptc || meta.comments?.length) {
        const clean = await image.rotate().toFormat(format).toBuffer({ resolveWithObject: true });
        bytes = clean.data;
        ({ width, height } = clean.info);
      } else {
        await image.stats(); // Decode the full image to reject damaged data after a valid header.
      }
    } catch {
      throw invalid();
    }
    if (bytes.length > MAX_IMAGE_BYTES) throw tooLarge();

    const hash = hashImage(bytes);
    const existing = this.db.get("SELECT hash FROM assets WHERE hash = ?", hash);
    if (existing) return this.get(hash);

    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const temporary = join(this.directory, `.${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, bytes, { flag: "wx", mode: 0o600, flush: true });
      renameSync(temporary, join(this.directory, hash));
    } finally {
      rmSync(temporary, { force: true });
    }
    // A crash before registration can leave an unreferenced file, which a repeat import can reuse safely.
    this.db.run("INSERT INTO assets VALUES (?, ?, ?, ?, ?, ?)", hash, mime, bytes.length, width, height, utcnow());
    return this.get(hash);
  }
}
