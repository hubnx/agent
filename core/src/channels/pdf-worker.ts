// A PDF read for the AI, as far as the library goes: runs in a worker thread that pdf.ts starts and ends past its limits,
// since a small PDF can ask for gigabytes or minutes (review of 0.3, finding 3). The only module that imports `unpdf` (MIT,
// carrying PDF.js: no native code), so replacing the library touches this file alone.

import { parentPort, workerData } from "node:worker_threads";
import { extractImages, extractText, getDocumentProxy } from "unpdf";
import type { PdfLimits, PdfRead } from "./pdf.ts";
import { pngWithin, type PngPicture } from "./png.ts";

/** What pdf.ts hands the worker. */
export type PdfWorkerInput = { readonly bytes: Uint8Array; readonly limits: PdfLimits };

type PdfDocument = Awaited<ReturnType<typeof getDocumentProxy>>;

/** Pictures smaller than this on a side are logos and rules, not a page. */
const smallestPagePicture = 100;

async function readPdfHere({ bytes, limits }: PdfWorkerInput): Promise<PdfRead> {
  let document: PdfDocument | null = null;
  try {
    // A picture past the limit is skipped by PDF.js before it decodes it, never decoded to be found too big.
    document = await getDocumentProxy(bytes, { maxImageSize: limits.pictureMaxPixels });
    const totalPages = document.numPages;
    const pages = Array.from({ length: Math.min(totalPages, limits.pages) }, (_, index) => index + 1);
    const { text: pageTexts } = await extractText(document, { pages, mergePages: false });
    const wording = pageTexts.map((page) => page.trim());
    if (wording.every((page) => page === "")) return await readScan(document, totalPages, pages, limits);
    return { kind: "text", totalPages, text: pagesAsText(wording, totalPages) };
  } catch (error) {
    // Said to the person as a plain line; the name of the failure is all that is logged (a file's words are theirs), by pdf.ts.
    const failure = error instanceof Error ? error.name : "unknown";
    return { kind: "unreadable", lockedWithPassword: failure === "PasswordException", failure };
  } finally {
    await document?.loadingTask.destroy().catch(() => undefined);
  }
}

/** Pages with words, each opened by its number so the AI can say where it found something. */
function pagesAsText(pageWords: readonly string[], totalPages: number): string {
  return pageWords
    .flatMap((words, index) => (words === "" ? [] : [totalPages > 1 ? `[Page ${index + 1}]\n${words}` : words]))
    .join("\n\n");
}

async function readScan(document: PdfDocument, totalPages: number, pages: readonly number[], limits: PdfLimits): Promise<PdfRead> {
  const pictures: PngPicture[] = [];
  for (const page of pages) {
    if (pictures.length >= limits.scanPictures) break;
    // The picture that covers most of the page is the scan; the others on it are marks and logos.
    const found = (await extractImages(document, page)).filter((image) => image.width >= smallestPagePicture && image.height >= smallestPagePicture);
    const largest = found.reduce<(typeof found)[number] | null>((best, image) => (best === null || image.width * image.height > best.width * best.height ? image : best), null);
    if (largest) pictures.push(pngWithin({ width: largest.width, height: largest.height, rgba: largest.data }, limits.pictureSide));
  }
  return pictures.length > 0 ? { kind: "scan", totalPages, pictures } : { kind: "nothing_to_read", totalPages };
}

if (!parentPort) throw new Error("pdf-worker.ts runs as a worker thread, started by pdf.ts");
parentPort.postMessage(await readPdfHere(workerData as PdfWorkerInput));
