import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { NETWORK_ERROR } from "./auth";

/**
 * Uploads a file to a URL the server signed (R2 through the Worker's `/files/*`,
 * never Convex storage) and returns the `storageId` the matching `record`
 * mutation takes.
 */
export async function uploadToSignedUrl(uploadUrl: string, fileUri: string, contentType: string) {
  const file = await fetch(fileUri);
  const body = await file.blob();
  let response: Response;
  try {
    response = await fetch(uploadUrl, { method: "POST", headers: { "content-type": contentType }, body });
  } catch {
    throw new Error(NETWORK_ERROR);
  }
  if (!response.ok) throw new Error("The file did not upload. Try again.");
  const stored = (await response.json().catch(() => null)) as { storageId?: string } | null;
  if (!stored?.storageId) throw new Error("The file did not upload. Try again.");
  return stored.storageId;
}

/** Resizes a photo as JPEG (default 1600 px / 0.72, or higher for label reading), so uploads stay small and sharp. */
export async function preparePhoto(
  uri: string,
  width?: number,
  height?: number,
  options?: { maxEdge?: number; quality?: number },
) {
  const maxEdge = options?.maxEdge ?? 1600;
  const quality = options?.quality ?? 0.72;
  const longest = Math.max(width ?? 0, height ?? 0);
  const context = ImageManipulator.manipulate(uri);
  let image: Awaited<ReturnType<typeof context.renderAsync>> | null = null;
  try {
    if (longest > maxEdge) {
      context.resize(width && height && width >= height ? { width: maxEdge } : { height: maxEdge });
    }
    image = await context.renderAsync();
    const saved = await image.saveAsync({ compress: quality, format: SaveFormat.JPEG });
    return saved.uri;
  } finally {
    image?.release();
    context.release();
  }
}
