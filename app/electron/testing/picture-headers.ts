// Just the start of a picture, enough to declare a size: a test's way to make a "picture" that would decode to
// gigabytes without making one (review of 0.3, finding 4).

const u32 = (value: number) => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
const u16 = (value: number) => [(value >>> 8) & 0xff, value & 0xff];

/** A PNG signature and its header chunk (the checksum is left empty: nothing here decodes it). */
export function pngHeader(width: number, height: number): Uint8Array {
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...u32(13), 0x49, 0x48, 0x44, 0x52, ...u32(width), ...u32(height), 8, 2, 0, 0, 0, 0, 0, 0, 0]);
}

/** A JPEG's start of image, one application segment, and its frame header (baseline, or progressive). */
export function jpegHeader(width: number, height: number, options: { readonly progressive?: boolean } = {}): Uint8Array {
  const application = [0xff, 0xe0, ...u16(6), 0x4a, 0x46, 0x49, 0x46];
  const frame = [0xff, options.progressive ? 0xc2 : 0xc0, ...u16(11), 8, ...u16(height), ...u16(width), 1, 1, 0x11, 0];
  return Uint8Array.from([0xff, 0xd8, ...application, ...frame]);
}
