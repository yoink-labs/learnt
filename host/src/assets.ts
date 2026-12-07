import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, statSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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

// libvips decodes the default APNG frame as an ordinary PNG. Walk chunk
// boundaries so compressed pixel data cannot be mistaken for animation markers.
function inspectPng(bytes: Buffer): { animated: boolean; tagged: boolean } {
  const pixelChunks = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND", "pHYs", "sRGB", "gAMA", "cHRM"]);
  let tagged = false;
  for (let offset = PNG_SIGNATURE.length; offset + 12 <= bytes.length;) {
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    offset += 12 + bytes.readUInt32BE(offset);
    if (type === "acTL") return { animated: true, tagged };
    if (!pixelChunks.has(type)) tagged = true;
    if (type === "IEND") return { animated: false, tagged: tagged || offset !== bytes.length };
  }
  throw new Error("Incomplete PNG");
}

// Re-encode JPEGs with application fields, comments, thumbnails or trailing
// bytes, including fields the decoder does not expose in its metadata API.
function taggedJpeg(bytes: Buffer): boolean {
  let offset = 2;
  while (offset < bytes.length) {
    const marker = bytes.indexOf(0xff, offset);
    if (marker < 0) break;
    offset = marker + 1;
    while (bytes[offset] === 0xff) offset++;
    const code = bytes[offset++];
    if (code === undefined) break;
    if (code === 0xd9) return offset !== bytes.length;
    if (code === 0 || (code >= 0xd0 && code <= 0xd7)) continue;
    if (offset + 2 > bytes.length) break;
    const length = bytes.readUInt16BE(offset);
    if (length < 2) break;
    if (code === 0xfe || (code >= 0xe0 && code <= 0xef)) {
      const plainJfif = code === 0xe0 && length === 16
        && bytes.toString("latin1", offset + 2, offset + 7) === "JFIF\0"
        && bytes[offset + 14] === 0 && bytes[offset + 15] === 0;
      if (!plainJfif) return true;
    }
    offset += length;
  }
  throw new Error("Incomplete JPEG");
}

function taggedWebp(bytes: Buffer): boolean {
  const pixelChunks = ["VP8 ", "VP8L", "VP8X", "ALPH"];
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    if (!pixelChunks.includes(bytes.toString("latin1", offset, offset + 4))) return true;
    const length = bytes.readUInt32LE(offset + 4);
    offset += 8 + length + length % 2;
  }
  return offset !== bytes.length || bytes.readUInt32LE(4) !== bytes.length - 8;
}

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

export type PreparedImage = Pick<ImageAsset, "mime" | "width" | "height" | "hash"> & { bytes: Buffer };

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
    try {
      return readFileSync(join(this.directory, asset.hash));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new CommandRejected("not_found", "Image asset file is missing.", 404);
      }
      throw error;
    }
  }

  verifiedBytes(asset: ImageAsset): Buffer | null {
    const path = join(this.directory, asset.hash);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isFile() || stat.size !== asset.size) throw new Error("Invalid asset file size.");
    const bytes = this.bytes(asset);
    if (hashImage(bytes) !== asset.hash) throw new Error("Invalid asset checksum.");
    return bytes;
  }

  /** Cache a bounded vision payload by the immutable source hash for this host run. */
  preview(asset: ImageAsset, side = 1800): Promise<{ data: string; mimeType: string }> {
    const key = `${asset.hash}:${side}`;
    const existing = this.previews.get(key);
    if (existing) return existing;
    const pending = sharp(this.bytes(asset), { limitInputPixels: MAX_PIXELS })
      .resize({ width: side, height: side, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" }).jpeg({ quality: 88 }).toBuffer()
      .then((buffer) => ({ data: buffer.toString("base64"), mimeType: "image/jpeg" }))
      .catch((error) => {
        if (this.previews.get(key) === pending) this.previews.delete(key);
        throw error;
      });
    this.previews.set(key, pending);
    if (this.previews.size > 8) this.previews.delete(this.previews.keys().next().value!);
    return pending;
  }

  private async importHeic(bytes: Buffer): Promise<ImageAsset> {
    let jpeg: Buffer;
    try {
      const decoder = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: "warning" });
      const meta = await decoder.metadata();
      if (meta.format !== "heif" || meta.compression !== "hevc" || (meta.pages ?? 1) !== 1
        || !meta.width || !meta.height || meta.width * meta.height > MAX_PIXELS) {
        throw new Error("Unsupported HEIC");
      }
      if (process.platform === "darwin") {
        // The packaged libvips can inspect HEIC, but omits the HEVC codec.
        mkdirSync(this.directory, { recursive: true, mode: 0o700 });
        const staging = mkdtempSync(join(this.directory, ".heic-"));
        try {
          const input = join(staging, "input.heic");
          const output = join(staging, "output.jpg");
          writeFileSync(input, bytes, { mode: 0o600 });
          await promisify(execFile)("/usr/bin/sips", ["-s", "format", "jpeg", input, "--out", output], { timeout: 30_000 });
          if (statSync(output).size > MAX_IMAGE_BYTES) throw tooLarge();
          jpeg = readFileSync(output);
        } finally {
          rmSync(staging, { recursive: true, force: true });
        }
      } else {
        jpeg = await decoder.rotate().jpeg().toBuffer();
      }
    } catch (error) {
      if (error instanceof CommandRejected) throw error;
      throw new CommandRejected("unsupported_image", "Export the HEIC photo as JPEG or PNG and try again.", 415);
    }
    return this.import(jpeg);
  }

  async import(bytes: Buffer, declaredType = ""): Promise<ImageAsset> {
    if (bytes.length > MAX_IMAGE_BYTES) throw tooLarge();
    // Detect HEIF even when the browser did not recognize its type.
    const brand = bytes.subarray(8, 12).toString("ascii");
    const heif = bytes.toString("latin1", 4, 8) === "ftyp" && /^(hei[cmsx]|hev[cmsx]|mif1|msf1)$/.test(brand);
    if (heif) return this.importHeic(bytes);
    return this.persist(await this.prepare(bytes, declaredType));
  }

  async prepare(bytes: Buffer, declaredType = ""): Promise<PreparedImage> {
    if (bytes.length > MAX_IMAGE_BYTES) throw tooLarge();
    const png = bytes.subarray(0, 8).equals(PNG_SIGNATURE);
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const webp = bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
    const format = png ? "png" : jpeg ? "jpeg" : webp ? "webp" : null;
    const invalid = () => new CommandRejected("unsupported_image", "Choose a valid still PNG, JPEG, or WebP image up to 24 megapixels.", 415);
    if (!format) {
      if (/^image\/hei[cf](?:-sequence)?(?:$|;)/i.test(declaredType)) {
        throw new CommandRejected("unsupported_image", "Export the HEIC photo as JPEG or PNG and try again.", 415);
      }
      throw invalid();
    }
    let mime: ImageAsset["mime"];
    let width: number;
    let height: number;
    try {
      const container = png ? inspectPng(bytes) : undefined;
      if (container?.animated) throw new Error("Animated PNG");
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
      const taggedContainer = container?.tagged || (jpeg && taggedJpeg(bytes)) || (webp && taggedWebp(bytes));
      if (taggedContainer || meta.hasProfile || meta.exif || meta.xmp || meta.iptc || meta.comments?.length) {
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

    return { bytes, hash: hashImage(bytes), mime, width, height };
  }

  persist({ bytes, hash, mime, width, height }: PreparedImage, repair = false): ImageAsset {
    const existing = this.db.get("SELECT hash FROM assets WHERE hash = ?", hash);
    if (existing) {
      const asset = this.get(hash);
      if (!repair) return asset;
      try {
        if (this.verifiedBytes(asset)) return asset;
      } catch {
        // Prepared bytes can restore the same content-addressed file.
      }
    }

    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const temporary = join(this.directory, `.${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, bytes, { flag: "wx", mode: 0o600, flush: true });
      renameSync(temporary, join(this.directory, hash));
    } finally {
      rmSync(temporary, { force: true });
    }
    // A crash before registration can leave an unreferenced file, which a repeat import can reuse safely.
    if (!existing) this.db.run("INSERT INTO assets VALUES (?, ?, ?, ?, ?, ?)", hash, mime, bytes.length, width, height, utcnow());
    return this.get(hash);
  }
}
