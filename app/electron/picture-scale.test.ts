// How a picture is prepared to send: its size, whether it keeps its see-through parts, and its name (each rule named).
import { describe, expect, it } from "vitest";
import { declaredSize, hasTransparency, nameFor, scaledSize } from "./picture-scale.ts";
import { jpegHeader, pngHeader } from "./testing/picture-headers.ts";

describe("scaling a picture to at most 2,048 pixels on its longer side", () => {
  it("leaves a picture within the limit as it is, however tall or wide", () => {
    expect(scaledSize(2048, 1000, 2048)).toEqual({ width: 2048, height: 1000 });
    expect(scaledSize(640, 2048, 2048)).toEqual({ width: 640, height: 2048 });
  });

  it("brings a wide picture down by its width and a tall one by its height, keeping its shape", () => {
    expect(scaledSize(4096, 3072, 2048)).toEqual({ width: 2048, height: 1536 });
    expect(scaledSize(3000, 6000, 2048)).toEqual({ width: 1024, height: 2048 });
  });

  it("never makes a side nothing", () => {
    expect(scaledSize(20_000, 3, 2048)).toEqual({ width: 2048, height: 1 });
  });
});

describe("whether a picture keeps its see-through parts", () => {
  const pixel = (alpha: number) => [10, 20, 30, alpha];
  it("is opaque when every pixel is fully solid, so a photo goes as JPEG", () => {
    expect(hasTransparency(new Uint8Array([...pixel(255), ...pixel(255), ...pixel(255)]))).toBe(false);
  });
  it("is see-through when any pixel is not, however faint and however late", () => {
    expect(hasTransparency(new Uint8Array([...pixel(255), ...pixel(255), ...pixel(254)]))).toBe(true);
    expect(hasTransparency(new Uint8Array([...pixel(0)]))).toBe(true);
  });
});

describe("the name a re-encoded picture goes under", () => {
  it("keeps a name whose ending already matches, in any case, and JPEG's two endings", () => {
    expect(nameFor("shot.png", "image/png")).toBe("shot.png");
    expect(nameFor("Photo.JPG", "image/jpeg")).toBe("Photo.JPG");
    expect(nameFor("photo.jpeg", "image/jpeg")).toBe("photo.jpeg");
  });
  it("gives the ending of what the picture became, so a screenshot saved as JPEG isn't called .png", () => {
    expect(nameFor("shot.png", "image/jpeg")).toBe("shot.jpg");
    expect(nameFor("photo.jpg", "image/png")).toBe("photo.png");
    expect(nameFor("animation.gif", "image/png")).toBe("animation.png");
  });
  it("adds an ending to a name without one, and keeps a long name's dots", () => {
    expect(nameFor("clipboard", "image/png")).toBe("clipboard.png");
    expect(nameFor("my.holiday.photo.webp", "image/jpeg")).toBe("my.holiday.photo.jpg");
  });
});

// Review of 0.3, finding 4: a small file can decode to gigabytes, so its size is read from its header, never by decoding it.
describe("the size a picture's header declares", () => {
  it("reads a PNG's width and height from its first chunk", () => {
    expect(declaredSize(pngHeader(20_000, 30_000))).toEqual({ width: 20_000, height: 30_000 });
    expect(declaredSize(pngHeader(1, 1))).toEqual({ width: 1, height: 1 });
  });

  it("reads a JPEG's from its frame header, past the markers before it, baseline or progressive", () => {
    expect(declaredSize(jpegHeader(4000, 3000))).toEqual({ width: 4000, height: 3000 });
    expect(declaredSize(jpegHeader(65_000, 40_000, { progressive: true }))).toEqual({ width: 65_000, height: 40_000 });
  });

  it("says nothing for what is neither, is cut short, or declares nothing", () => {
    expect(declaredSize(new Uint8Array())).toBeNull();
    expect(declaredSize(new TextEncoder().encode("GIF89a not a PNG or JPEG"))).toBeNull();
    expect(declaredSize(pngHeader(10, 10).subarray(0, 20))).toBeNull();
    expect(declaredSize(jpegHeader(10, 10).subarray(0, 16))).toBeNull();
    expect(declaredSize(pngHeader(0, 10))).toBeNull();
    // A JPEG that starts its scan before any frame header, and one whose marker lengths loop on themselves.
    expect(declaredSize(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
    expect(declaredSize(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
  });
});
