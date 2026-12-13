// The arithmetic of preparing a picture to send, apart from Electron's `nativeImage` that does the pixels
// (attachment-files.ts), so it can be tested without a window (docs/decisions/0.3-features.md › 1).

/** The size a picture is scaled to so its longer side is at most `longestSide`, its shape kept; a smaller one is left as it is. */
export function scaledSize(width: number, height: number, longestSide: number): { readonly width: number; readonly height: number } {
  const longer = Math.max(width, height);
  if (longer <= longestSide) return { width, height };
  const factor = longestSide / longer;
  // Never a side of zero: a hairline-thin picture keeps one pixel.
  return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) };
}

export type PictureSize = { readonly width: number; readonly height: number };

/**
 * The width and height a PNG's or JPEG's header declares, read without decoding a pixel: null when the bytes are neither,
 * are cut short before the size, or declare none. A picture is refused or decoded by this, never by decoding it to see.
 */
export function declaredSize(bytes: Uint8Array): PictureSize | null {
  const size = bytes[0] === 0x89 ? pngSize(bytes) : bytes[0] === 0xff ? jpegSize(bytes) : null;
  return size !== null && size.width > 0 && size.height > 0 ? size : null;
}

function pngSize(bytes: Uint8Array): PictureSize | null {
  // The signature, then the header chunk, which always comes first: its length, "IHDR", width and height.
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
  if (bytes.length < 24 || !signature.every((byte, at) => bytes[at] === byte)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** Frame headers, whichever way the picture is coded; 0xc4, 0xc8 and 0xcc share their range but are not frames. */
const isFrameMarker = (marker: number) => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

function jpegSize(bytes: Uint8Array): PictureSize | null {
  if (bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let at = 2;
  // Each segment is 0xff, its marker and its length (which counts itself); the frame header names the size.
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) at += 1;
    else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) at += 2;
    else {
      const length = view.getUint16(at + 2);
      if (isFrameMarker(marker)) return at + 9 <= bytes.length ? { width: view.getUint16(at + 7), height: view.getUint16(at + 5) } : null;
      // The scan's data begins: no frame header came before it. A length under 2 would never move on.
      if (marker === 0xda || length < 2) return null;
      at += 2 + length;
    }
  }
  return null;
}

/**
 * Whether any pixel of a 32-bit bitmap (blue, green, red, alpha each, as `nativeImage.toBitmap()` gives it) is not
 * fully opaque: a picture that is, is a photo and goes as JPEG; one that isn't keeps its see-through parts as PNG.
 */
export function hasTransparency(bitmap: Uint8Array): boolean {
  for (let alpha = 3; alpha < bitmap.length; alpha += 4) if (bitmap[alpha] !== 255) return true;
  return false;
}

export type EncodedAs = "image/png" | "image/jpeg";

/** The file name with the ending its new encoding has, so a PNG re-encoded as a JPEG isn't called ".png". Nothing else of the name changes. */
export function nameFor(name: string, encodedAs: EncodedAs): string {
  const ending = encodedAs === "image/png" ? ".png" : ".jpg";
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 && name.length - dot <= 12 ? name.slice(0, dot) : name;
  const current = dot > 0 ? name.slice(dot).toLowerCase() : "";
  if (current === ending || (encodedAs === "image/jpeg" && current === ".jpeg")) return name;
  return `${stem}${ending}`;
}
