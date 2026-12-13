// A PNG writer for the pictures taken out of a scanned PDF (docs/decisions/0.3-features.md › 1): the core runs where
// Electron's picture scaling isn't, and no canvas library is added for one job, so a page's picture is shrunk here by
// averaging blocks of pixels and written as an 8-bit RGB PNG with Node's own zlib.

import { crc32, deflateSync } from "node:zlib";

/** A picture as the PDF reader hands it over: four bytes a pixel, row by row from the top. */
export type RgbaPicture = { readonly width: number; readonly height: number; readonly rgba: Uint8Array };

export type PngPicture = { readonly bytes: Uint8Array; readonly width: number; readonly height: number };

const signature = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * The picture as a PNG whose longer side is at most `longestSide` (a smaller one is never enlarged). Transparency is
 * shown on white, as a scan on paper would be.
 */
export function pngWithin(picture: RgbaPicture, longestSide: number): PngPicture {
  const { width, height, rgba } = picture;
  if (width < 1 || height < 1 || rgba.length !== width * height * 4) throw new Error("The picture has no pixels to write");
  const shrink = Math.max(1, Math.max(width, height) / longestSide);
  const outWidth = Math.max(1, Math.round(width / shrink));
  const outHeight = Math.max(1, Math.round(height / shrink));
  // Each row starts with its filter byte, 0 (none).
  const rows = Buffer.alloc((outWidth * 3 + 1) * outHeight);
  for (let y = 0; y < outHeight; y++) {
    const fromY = Math.floor((y * height) / outHeight);
    const toY = Math.max(fromY + 1, Math.floor(((y + 1) * height) / outHeight));
    const rowStart = y * (outWidth * 3 + 1) + 1;
    for (let x = 0; x < outWidth; x++) {
      const fromX = Math.floor((x * width) / outWidth);
      const toX = Math.max(fromX + 1, Math.floor(((x + 1) * width) / outWidth));
      let red = 0;
      let green = 0;
      let blue = 0;
      for (let sourceY = fromY; sourceY < toY; sourceY++) {
        for (let sourceX = fromX; sourceX < toX; sourceX++) {
          const at = (sourceY * width + sourceX) * 4;
          const opacity = rgba[at + 3]! / 255;
          red += rgba[at]! * opacity + 255 * (1 - opacity);
          green += rgba[at + 1]! * opacity + 255 * (1 - opacity);
          blue += rgba[at + 2]! * opacity + 255 * (1 - opacity);
        }
      }
      const count = (toX - fromX) * (toY - fromY);
      rows[rowStart + x * 3] = Math.round(red / count);
      rows[rowStart + x * 3 + 1] = Math.round(green / count);
      rows[rowStart + x * 3 + 2] = Math.round(blue / count);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(outWidth, 0);
  header.writeUInt32BE(outHeight, 4);
  // 8 bits a channel, color type 2 (RGB), the one compression and filter method, no interlacing.
  header.set([8, 2, 0, 0, 0], 8);
  const bytes = Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
  return { bytes, width: outWidth, height: outHeight };
}

function chunk(type: string, data: Buffer): Buffer {
  const typed = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(crc32(typed), 0);
  return Buffer.concat([length, typed, check]);
}
