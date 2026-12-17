/**
 * Shrinks images in the browser before upload so storage stays small while the
 * picture stays easy to view. Presets are tuned per use:
 * - photo: asset photos, viewed in a ~4:3 card, so 1600px JPEG is plenty.
 * - document: invoice scans and photos, kept larger so small print stays legible.
 * - logo: sidebar/sign-in marks, kept as PNG so transparency survives.
 *
 * HEIC/HEIF (iPhone photos) always comes out as JPEG: Safari decodes it
 * natively, other browsers through libheif (WebAssembly, loaded only when
 * needed), because Chrome, Edge and Firefox cannot show a stored HEIC.
 *
 * Anything else the browser cannot decode (SVG, animated GIF) uploads
 * unchanged, and if the re-encoded file is not smaller than the original, the
 * original wins.
 */
export type ImagePreset = "photo" | "document" | "logo";

const PRESETS: Record<ImagePreset, { maxEdge: number; type: "image/jpeg" | "image/png"; quality?: number }> = {
  photo: { maxEdge: 1600, type: "image/jpeg", quality: 0.72 },
  document: { maxEdge: 2400, type: "image/jpeg", quality: 0.8 },
  logo: { maxEdge: 512, type: "image/png" },
};

const SKIP_TYPES = new Set(["image/svg+xml", "image/gif"]);

/** File-picker filter that also offers HEIC where the OS gives it no image/ type. */
export const PHOTO_ACCEPT = "image/*,.heic,.heif";

/**
 * True for HEIC/HEIF files. Windows and some Android pickers give these an
 * empty type, so the extension counts too.
 */
export function isHeicFile(file: File): boolean {
  const type = file.type.trim().toLowerCase();
  if (type === "image/heic" || type === "image/heif" || type === "image/heic-sequence" || type === "image/heif-sequence") {
    return true;
  }
  return /\.(heic|heif)$/i.test(file.name);
}

/** An image the browser can upload as a photo: any image/ type, or HEIC by extension. */
export function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || isHeicFile(file);
}

export class ImageDecodeError extends Error {}

async function decode(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file);
  } catch (error) {
    if (!isHeicFile(file)) {
      throw error;
    }
  }
  try {
    const worker = new Worker(new URL("./heic.worker.ts", import.meta.url), { type: "module" });
    try {
      const pixels = await new Promise<ImageData>((resolve, reject) => {
        worker.onmessage = ({ data }: MessageEvent<ImageData | null>) =>
          data ? resolve(data) : reject(new Error("HEIC decode failed"));
        worker.onerror = worker.onmessageerror = reject;
        worker.postMessage(file);
      });
      return await createImageBitmap(pixels);
    } finally {
      worker.terminate();
    }
  } catch {
    throw new ImageDecodeError("That HEIC photo could not be read. Try exporting it as JPEG.");
  }
}

export async function compressImage(file: File, preset: ImagePreset): Promise<Blob> {
  const heic = isHeicFile(file);
  if ((!file.type.startsWith("image/") && !heic) || SKIP_TYPES.has(file.type) || typeof document === "undefined") {
    return file;
  }
  const { maxEdge, type, quality } = PRESETS[preset];
  let bitmap: ImageBitmap;
  try {
    bitmap = await decode(file);
  } catch (error) {
    // A HEIC that cannot be decoded would upload as a photo most browsers can't show.
    if (error instanceof ImageDecodeError) {
      throw error;
    }
    return file;
  }
  try {
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      if (heic) throw new ImageDecodeError("That HEIC photo could not be converted. Try exporting it as JPEG.");
      return file;
    }
    if (type === "image/jpeg") {
      // JPEG has no alpha; paint white so transparent PNGs don't turn black.
      context.fillStyle = "#fff";
      context.fillRect(0, 0, width, height);
    }
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
    if (heic) {
      if (!blob) throw new ImageDecodeError("That HEIC photo could not be converted. Try exporting it as JPEG.");
      return blob;
    }
    if (!blob || blob.size >= file.size) {
      return file;
    }
    return blob;
  } catch (error) {
    if (error instanceof ImageDecodeError) {
      throw error;
    }
    return file;
  } finally {
    bitmap.close();
  }
}

/** File name with the extension matching the compressed type. */
export function renameForType(original: string, type: string): string {
  const base = original.replace(/\.[^.]+$/, "") || "image";
  const ext = type === "image/jpeg" ? "jpg" : (type.split("/")[1] ?? "img");
  return `${base}.${ext}`;
}
