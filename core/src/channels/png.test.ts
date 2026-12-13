import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { pngWithin } from "./png.ts";

/** The PNG's size and its rows' pixels, read back from its own bytes: signature, header, one data chunk, end. */
function read(bytes: Uint8Array) {
  const png = Buffer.from(bytes);
  expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunks: { type: string; data: Buffer }[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    chunks.push({ type: png.toString("ascii", at + 4, at + 8), data: png.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  const header = chunks[0]!.data;
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const raw = inflateSync(chunks.find((chunk) => chunk.type === "IDAT")!.data);
  const rows = Array.from({ length: height }, (_, y) => [...raw.subarray(y * (width * 3 + 1) + 1, (y + 1) * (width * 3 + 1))]);
  return { types: chunks.map((chunk) => chunk.type), colorType: header[9], width, height, rows };
}

const solid = (width: number, height: number, pixel: readonly [number, number, number, number]) => ({ width, height, rgba: Uint8Array.from({ length: width * height * 4 }, (_, at) => pixel[at % 4]!) });

describe("a picture written as a PNG for a scanned PDF's page", () => {
  it("is an 8-bit RGB PNG of the same size when it is already small enough", () => {
    const written = pngWithin({ width: 2, height: 1, rgba: Uint8Array.from([255, 0, 0, 255, 0, 0, 255, 255]) }, 2048);
    expect(read(written.bytes)).toEqual({ types: ["IHDR", "IDAT", "IEND"], colorType: 2, width: 2, height: 1, rows: [[255, 0, 0, 0, 0, 255]] });
    expect([written.width, written.height]).toEqual([2, 1]);
  });

  it("is shrunk to at most 2,048 pixels on its long side, keeping its shape, by averaging", () => {
    const written = pngWithin(solid(4096, 1024, [10, 20, 30, 255]), 2048);
    expect([written.width, written.height]).toEqual([2048, 512]);
    const { rows } = read(written.bytes);
    expect(rows).toHaveLength(512);
    expect(rows[0]!.slice(0, 6)).toEqual([10, 20, 30, 10, 20, 30]);
    // Two colors side by side meet in the middle, with each half unmixed.
    const halves = pngWithin({ width: 4, height: 1, rgba: Uint8Array.from([0, 0, 0, 255, 0, 0, 0, 255, 200, 200, 200, 255, 200, 200, 200, 255]) }, 2);
    expect(read(halves.bytes).rows).toEqual([[0, 0, 0, 200, 200, 200]]);
  });

  it("shows transparency on white, as a scan on paper would be", () => {
    expect(read(pngWithin(solid(1, 1, [0, 0, 0, 0]), 2048).bytes).rows).toEqual([[255, 255, 255]]);
  });

  it("refuses a picture whose pixels don't match its size, rather than writing a wrong one", () => {
    expect(() => pngWithin({ width: 2, height: 2, rgba: new Uint8Array(4) }, 2048)).toThrow("no pixels");
  });
});
