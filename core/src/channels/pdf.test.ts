// A PDF is read in a worker thread that is ended past a time or memory limit, or by Stop (review of 0.3, finding 3: a 3.7 MB
// scan took 64 s and 5.3 GB of the one process the window and every chat run in). Each test names the rule it guards.
import { afterEach, describe, expect, it } from "vitest";
import { readPdf, stopReadingPdfs, type PdfLimits } from "./pdf.ts";
import { scannedPdf, slowToReadPdf, textPdf } from "./testing/pdf-fixture.ts";

/** What attachments.ts reads with, but for the one limit a test is about. */
const limits = (changes: Partial<PdfLimits> = {}): PdfLimits => ({ pages: 100, scanPictures: 5, pictureSide: 2048, pictureMaxPixels: 50_000_000, timeoutMs: 60_000, memoryBytes: 4 * 1024 ** 3, ...changes });

afterEach(() => {
  stopReadingPdfs();
});

describe("reading a PDF in a worker thread", () => {
  it("reads text and a scan as it always did, and leaves the bytes it was given whole", async () => {
    const bytes = textPdf(["Total due 120"]);
    const before = bytes.slice();
    expect(await readPdf(bytes, limits())).toEqual({ kind: "text", totalPages: 1, text: "Total due 120" });
    expect(bytes).toEqual(before);
    expect(await readPdf(scannedPdf([{ width: 300, height: 400, color: [9, 9, 9] }]), limits())).toMatchObject({ kind: "scan", totalPages: 1 });
  });

  it("gives up on a PDF that takes past its time limit, and says it took too long", async () => {
    const started = Date.now();
    expect(await readPdf(slowToReadPdf(40), limits({ timeoutMs: 400 }))).toEqual({ kind: "gave_up", why: "too_slow" });
    // Ended at its limit, not left to finish (the bomb takes several seconds).
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it("gives up on a PDF that holds more memory than its limit, the pictures' and streams' beside JavaScript's own", async () => {
    // A 7,000 by 7,000 picture is 147 MB as it is stored, and more once decoded.
    const bomb = scannedPdf([{ width: 7_000, height: 7_000, color: [0, 0, 0] }]);
    expect(await readPdf(bomb, limits({ memoryBytes: 150 * 1024 ** 2 }))).toEqual({ kind: "gave_up", why: "too_much_memory" });
  }, 30_000);

  it("never decodes a picture past its pixel limit: the scan is left out, not read", async () => {
    const scan = scannedPdf([{ width: 2_000, height: 1_000, color: [1, 2, 3] }]);
    expect(await readPdf(scan, limits({ pictureMaxPixels: 1_000_000 }))).toEqual({ kind: "nothing_to_read", totalPages: 1 });
    expect(await readPdf(scan, limits({ pictureMaxPixels: 3_000_000 }))).toMatchObject({ kind: "scan" });
  });

  it("is ended by Stop, which says it was stopped and ends every PDF being read", async () => {
    expect(stopReadingPdfs()).toBe(false);
    const first = readPdf(slowToReadPdf(40), limits());
    const second = readPdf(slowToReadPdf(40), limits());
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(stopReadingPdfs()).toBe(true);
    expect(await Promise.all([first, second])).toEqual([
      { kind: "gave_up", why: "stopped" },
      { kind: "gave_up", why: "stopped" },
    ]);
    expect(stopReadingPdfs()).toBe(false);
  });
});
