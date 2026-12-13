/** Reads what the icon script and its tests need from a PNG, with Node alone: its size, and whether anything shows. */
import { inflateSync } from "node:zlib";

export function pngSize(png: Buffer): { width: number; height: number } {
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

/**
 * True when every pixel is clear. Headless Chrome once saved a tile before it painted (Square44x44Logo at 200 %,
 * 2026-12-09), which the size check alone let through. For the 8-bit pictures the icon script draws.
 */
export function isBlankPng(png: Buffer): boolean {
  const { width } = pngSize(png);
  const [depth, colorType] = [png[24], png[25]];
  // Chrome saves a picture with no clear pixel as RGB, without alpha: opaque, so never blank.
  if (depth === 8 && colorType === 2) return false;
  if (depth !== 8 || colorType !== 6) throw new Error(`PNG_UNREAD: isBlankPng reads 8-bit RGB and RGBA, not depth ${depth} type ${colorType}`);
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") data.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const pixels = inflateSync(Buffer.concat(data));
  const row = 1 + width * 4;
  // Each row starts with its filter byte; a clear picture's rows hold only zeros after it, whatever the filter.
  for (let at = 0; at < pixels.length; at++) if (at % row !== 0 && pixels[at] !== 0) return false;
  return true;
}
