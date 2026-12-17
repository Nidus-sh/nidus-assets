import createLibheif from "libheif-js/libheif-wasm/libheif.js";
import wasmUrl from "libheif-js/libheif-wasm/libheif.wasm?url";

// The generated bindings omit the high-level decoder exposed by libheif-js.
type HeifImage = {
  is_primary(): boolean;
  get_width(): number;
  get_height(): number;
  display(target: ImageData, done: (result: ImageData | null) => void): void;
  free(): void;
};
type Decoder = { decoder: number | null; decode(bytes: Uint8Array): HeifImage[] };

async function decode(file: Blob) {
  const response = await fetch(wasmUrl);
  if (!response.ok) throw new Error("Could not load HEIC decoder");
  const wasmBinary = new Uint8Array(await response.arrayBuffer());
  const lib = createLibheif({ wasmBinary }) as ReturnType<typeof createLibheif> & {
    HeifDecoder: new () => Decoder;
  };
  const decoder = new lib.HeifDecoder();
  let images: HeifImage[] = [];
  try {
    images = decoder.decode(new Uint8Array(await file.arrayBuffer()));
    const image = images.find((candidate) => candidate.is_primary()) ?? images[0];
    if (!image) return null;
    const pixels = new ImageData(image.get_width(), image.get_height());
    return await new Promise<ImageData | null>((resolve) => image.display(pixels, resolve));
  } finally {
    for (const image of images) image.free();
    if (decoder.decoder) lib._heif_context_free(decoder.decoder);
  }
}

self.onmessage = async ({ data }: MessageEvent<Blob>) => {
  const pixels = await decode(data).catch(() => null);
  self.postMessage(pixels, { transfer: pixels ? [pixels.data.buffer] : [] });
};
