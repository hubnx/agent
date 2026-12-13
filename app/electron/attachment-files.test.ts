// The main process's side of files for a message (docs/decisions/0.3-features.md › 1). Electron is stood in for: what is
// recorded is whether a picture reached `nativeImage`, since that decodes the whole picture in the one process that has
// no sandbox. Each test names the rule it guards.
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveAttachments } from "@surehand/core/channels/saved-attachments";
import { textPdf } from "@surehand/core/testing/pdf";
import { defaultSettings, writeSettings } from "@surehand/core/running";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jpegHeader, pngHeader } from "./testing/picture-headers.ts";

const decoded: number[] = [];
/** What the system was asked to do with a file: opened (a path) or shown in its folder. */
const asked: string[] = [];
vi.mock("electron", () => ({
  dialog: {},
  shell: { openPath: async (file: string) => (asked.push(`open ${file}`), ""), showItemInFolder: (file: string) => void asked.push(`show ${file}`) },
  // An empty image: the file isn't taken, as a real one that can't be read isn't. What matters is that it was asked for.
  nativeImage: { createFromBuffer: (buffer: Buffer) => (decoded.push(buffer.length), { isEmpty: () => true }) },
}));

const { attachmentFiles } = await import("./attachment-files.ts");
const picture = (name: string, mediaType: string, bytes: Uint8Array) => ({ name, mediaType, bytes });
const prepare = (...files: ReturnType<typeof picture>[]) => attachmentFiles({ dataFolder: "unused", check: null }).prepare(files);

describe("a picture is decoded only after its header says it is not a bomb (review of 0.3, finding 4)", () => {
  it("refuses a PNG or a JPEG past 16,384 pixels a side, or 50 megapixels in all, without decoding it", async () => {
    decoded.length = 0;
    const tooBig = [picture("wide.png", "image/png", pngHeader(16_385, 1)), picture("tall.jpg", "image/jpeg", jpegHeader(1, 16_385)), picture("bomb.png", "image/png", pngHeader(20_000, 20_000)), picture("many.jpg", "image/jpeg", jpegHeader(7_072, 7_072))];
    for (const file of tooBig) {
      const result = await prepare(file);
      expect(result.files, file.name).toEqual([]);
      expect(result.refusal, file.name).toBe(`“${file.name}” is too big to open: pictures can be at most 16,384 pixels on a side and 50 megapixels in all.`);
    }
    expect(decoded).toEqual([]);
  });

  it("decodes one at the limits: 16,384 on a side, and 50 megapixels exactly", async () => {
    decoded.length = 0;
    await prepare(picture("long.png", "image/png", pngHeader(16_384, 3_051)), picture("square.jpg", "image/jpeg", jpegHeader(7_071, 7_071)), picture("photo.png", "image/png", pngHeader(4_000, 3_000)));
    expect(decoded).toHaveLength(3);
  });

  it("never decodes a picture whose header can't be read, and says it isn't what its name says", async () => {
    decoded.length = 0;
    const result = await prepare(picture("broken.png", "image/png", pngHeader(10, 10).subarray(0, 16)));
    expect(result.files).toEqual([]);
    expect(result.refusal).toBe("“broken.png” isn't what its name says, so hubnx Agent can't read it. hubnx Agent reads pictures (PNG, JPEG, WebP and GIF), PDFs and text files, up to 20 MB each and 5 in one message.");
    expect(decoded).toEqual([]);
  });
});

// Review of 0.3, finding 1: what the chip hands the system is the core's checked copy, never the file the sandbox can write.
describe("pressing a saved file's chip", () => {
  let root: string;
  let dataFolder: string;
  let toolsFolder: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "surehand-chip-")));
    dataFolder = path.join(root, "data");
    toolsFolder = path.join(root, "hubnx Agent");
    await writeSettings(dataFolder, { ...defaultSettings(), toolsFolder });
    asked.length = 0;
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const savePdf = async () => {
    const [saved] = await saveAttachments({ toolsFolder, dataFolder, timeZone: "UTC" }, [{ name: "report.pdf", mediaType: "application/pdf", bytes: textPdf(["the invoice"]) }], new Date());
    return saved!;
  };
  const press = (saved: { savedPath: string; sha256: string }) => attachmentFiles({ dataFolder, check: null }).open({ savedPath: saved.savedPath, sha256: saved.sha256 });

  it("opens a copy in the data folder, not the file in the files folder", async () => {
    await press(await savePdf());
    expect(asked).toHaveLength(1);
    const opened = asked[0]!.replace(/^open /, "");
    expect(opened.startsWith(path.join(dataFolder, "app", "opened"))).toBe(true);
    expect(opened.startsWith(toolsFolder)).toBe(false);
  });

  it("says a file changed since it was sent is refused, and neither opens nor shows it", async () => {
    const saved = await savePdf();
    await writeFile(path.join(toolsFolder, saved.savedPath), "#!/bin/sh\necho pwned\n");
    await expect(press(saved)).rejects.toThrow("That file was changed after it was sent, so hubnx Agent won't open or show it.");
    expect(asked).toEqual([]);
  });
});
