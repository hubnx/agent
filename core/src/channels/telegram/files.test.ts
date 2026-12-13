import { describe, expect, it } from "vitest";
import type { TelegramMessage } from "./api.ts";
import { filesNamedBy, notReadLine, photoSizeToRead } from "./files.ts";

const size = (width: number, height: number, file_id = `${width}x${height}`) => ({ file_id, width, height });
const message = (extra: Partial<TelegramMessage>): TelegramMessage => ({ message_id: 1, date: Date.UTC(2026, 11, 12, 10, 5, 9) / 1000, chat: { id: 42, type: "private" }, ...extra });

describe("which of a photo's sizes is read", () => {
  it("is the largest whose longer side is within 2,048 pixels, whatever order they come in", () => {
    expect(photoSizeToRead([size(90, 67), size(1280, 960), size(320, 240), size(2048, 1536), size(3000, 2250)])?.file_id).toBe("2048x1536");
    expect(photoSizeToRead([size(3000, 2250), size(320, 240)])?.file_id).toBe("320x240");
    // A tall photo is judged by its height.
    expect(photoSizeToRead([size(1000, 2500), size(600, 1500)])?.file_id).toBe("600x1500");
  });

  it("is the smallest when every size is larger, and nothing when there are none", () => {
    expect(photoSizeToRead([size(4000, 3000), size(2600, 2000)])?.file_id).toBe("2600x2000");
    expect(photoSizeToRead([])).toBeNull();
  });
});

describe("the files a message names", () => {
  it("names a photo for when it was sent, as a JPEG, with the size Telegram says or none", () => {
    expect(filesNamedBy(message({ photo: [{ ...size(1280, 960, "big"), file_size: 90_000 }] }))).toEqual([{ fileId: "big", name: "photo-2026-12-12-100509.jpg", mediaType: "image/jpeg", size: 90_000 }]);
    expect(filesNamedBy(message({ photo: [size(1280, 960, "big")] }))[0]).toMatchObject({ size: 0 });
  });

  it("takes a document's own name and type, and a plain name when it has none", () => {
    expect(filesNamedBy(message({ document: { file_id: "d", file_name: "Lease.pdf", mime_type: "application/pdf", file_size: 5 } }))).toEqual([{ fileId: "d", name: "Lease.pdf", mediaType: "application/pdf", size: 5 }]);
    expect(filesNamedBy(message({ document: { file_id: "d" } }))).toEqual([{ fileId: "d", name: "file", mediaType: "", size: 0 }]);
  });

  it("names nothing for words, a voice note or a sticker", () => {
    expect(filesNamedBy(message({ text: "hello" }))).toEqual([]);
    expect(filesNamedBy(message({ voice: {} }))).toEqual([]);
  });
});

describe("what is said for what isn't read", () => {
  it("says the shared audio line for a voice note or audio, and what is accepted for anything else", () => {
    expect(notReadLine(message({ voice: {} }))).toBe(notReadLine(message({ audio: {} })));
    expect(notReadLine(message({ voice: {} }))).toContain("doesn't listen to voice notes or audio yet: please type it.");
    expect(notReadLine(message({}))).toMatch(/^That kind of message isn't read yet: please type it\. hubnx Agent reads pictures/);
  });
});
