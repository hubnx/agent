// A PDF read for the AI: its text, or, for a scan with none, the pictures the scan is made of. The reading itself runs in
// a worker thread (pdf-worker.ts) that is ended past a time or memory limit, or when Stop is pressed, since a small PDF
// can ask for gigabytes or minutes and the person's window and chats go on meanwhile (review of 0.3, finding 3).

import { Worker } from "node:worker_threads";
import type { PdfGaveUp } from "./attachment-rules.ts";
import type { PdfWorkerInput } from "./pdf-worker.ts";
import type { PngPicture } from "./png.ts";

export type PdfLimits = {
  /** The most pages read, text or pictures. */
  readonly pages: number;
  /** The most page pictures taken from a scan. */
  readonly scanPictures: number;
  /** The longer side of a page picture, in pixels. */
  readonly pictureSide: number;
  /** The most pixels in one picture of a page that is decoded: a bigger one is left out, not decoded. */
  readonly pictureMaxPixels: number;
  /** How long the reading may take before it is ended. */
  readonly timeoutMs: number;
  /** The most memory the reading may hold, JavaScript's own and the pictures' and streams' beside it, before it is ended. */
  readonly memoryBytes: number;
};

/** What the worker reports when it got to the end. */
export type PdfRead =
  /** `text` is every page read, each opened by its number; how much of it is kept is the caller's call. */
  | { readonly kind: "text"; readonly totalPages: number; readonly text: string }
  /** No text anywhere in the pages read: one picture per page, as the scan holds it. */
  | { readonly kind: "scan"; readonly totalPages: number; readonly pictures: readonly PngPicture[] }
  /** No text, and no picture to take: something the AI can't be given. */
  | { readonly kind: "nothing_to_read"; readonly totalPages: number }
  | { readonly kind: "unreadable"; readonly lockedWithPassword: boolean; /** The failure's name, for the log. */ readonly failure: string };

export type PdfReading = PdfRead | { readonly kind: "gave_up"; readonly why: PdfGaveUp };

/** How often the worker's memory is looked at while it works. */
const memoryCheckEveryMs = 100;

/** Each reading under way, by the way to end it: what Stop and closing reach. */
const underWay = new Set<() => void>();

/** Ends every PDF being read (Stop, closing): each answers "stopped". False when none was. */
export function stopReadingPdfs(): boolean {
  const reading = underWay.size > 0;
  for (const stop of [...underWay]) stop();
  return reading;
}

/** The worker's own file: beside this one as TypeScript when run from source, beside the bundle once built into the app. */
const workerFile = () => new URL(import.meta.url.endsWith(".ts") ? "./pdf-worker.ts" : "./pdf-worker.mjs", import.meta.url);

export function readPdf(bytes: Uint8Array, limits: PdfLimits): Promise<PdfReading> {
  return new Promise((resolve) => {
    // The worker is given its own copy of the bytes (they are cloned, not handed over): the caller still saves the file.
    const input: PdfWorkerInput = { bytes, limits };
    const worker = new Worker(workerFile(), { workerData: input });
    let checking = false;
    const finish = (reading: PdfReading) => {
      if (!underWay.delete(stop)) return;
      clearTimeout(timer);
      clearInterval(memoryWatch);
      void worker.terminate();
      resolve(reading);
    };
    const stop = () => finish({ kind: "gave_up", why: "stopped" });
    underWay.add(stop);
    const timer = setTimeout(() => finish({ kind: "gave_up", why: "too_slow" }), limits.timeoutMs);
    // Asked of the worker from here, so a worker busy with one long step is still looked at.
    const memoryWatch = setInterval(() => {
      if (checking) return;
      checking = true;
      worker.getHeapStatistics().then(
        (heap) => {
          checking = false;
          if (heap.total_heap_size + heap.external_memory > limits.memoryBytes) finish({ kind: "gave_up", why: "too_much_memory" });
        },
        () => (checking = false),
      );
    }, memoryCheckEveryMs);
    worker.once("message", (reading: PdfRead) => {
      if (reading.kind === "unreadable") console.error(`surehand_pdf_unreadable: ${reading.failure}`);
      finish(reading);
    });
    worker.once("error", (error: Error & { code?: string }) => {
      if (error.code === "ERR_WORKER_OUT_OF_MEMORY") return finish({ kind: "gave_up", why: "too_much_memory" });
      console.error(`surehand_pdf_worker_failed: ${error.name}: ${error.message}`);
      finish({ kind: "unreadable", lockedWithPassword: false, failure: error.name });
    });
    // Gone without a word: nothing was read, and the file is said not to be readable rather than waited for.
    worker.once("exit", () => {
      if (!underWay.has(stop)) return;
      console.error("surehand_pdf_worker_failed: the worker ended without an answer");
      finish({ kind: "unreadable", lockedWithPassword: false, failure: "WorkerExited" });
    });
  });
}
