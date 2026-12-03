// A downloaded export as a zip (ChatGPT's, Claude's): its files listed from the zip's own index and each read as a
// stream, never unpacked to disk (an export can be gigabytes). The one module that knows the yauzl library. Opened
// as an import opens anything: no link followed, only a plain file; yauzl checks each entry's size as it's read.

import { closeSync, constants, fstatSync, openSync } from "node:fs";
import yauzl from "yauzl";

export type ZipEntry = { readonly name: string; readonly bytes: number };

export type OpenZip = {
  readonly entries: readonly ZipEntry[];
  /** An entry's bytes, as they're unpacked. */
  chunks(name: string): AsyncIterable<Buffer>;
  close(): void;
};

export async function openZip(path: string): Promise<OpenZip | { readonly skipped: string }> {
  let descriptor: number;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { skipped: code === "ENOENT" ? "it isn't there" : code === "ELOOP" ? "it's a link to somewhere else, which an import never follows" : `it couldn't be opened (${code ?? "an error"})` };
  }
  if (!fstatSync(descriptor).isFile()) {
    closeSync(descriptor);
    return { skipped: "it isn't a plain file" };
  }
  const zip = await new Promise<yauzl.ZipFile | Error>((resolve) => yauzl.fromFd(descriptor, { lazyEntries: true, autoClose: false, validateEntrySizes: true }, (error, opened) => resolve(error ?? opened!)));
  if (zip instanceof Error) {
    closeSync(descriptor);
    return { skipped: "it isn't a zip hubnx Agent can read" };
  }
  const found = new Map<string, yauzl.Entry>();
  try {
    await new Promise<void>((resolve, reject) => {
      zip.on("entry", (entry: yauzl.Entry) => {
        // Folders end in "/"; only files are entries here.
        if (!entry.fileName.endsWith("/")) found.set(entry.fileName, entry);
        zip.readEntry();
      });
      zip.on("end", () => resolve());
      zip.on("error", reject);
      zip.readEntry();
    });
  } catch {
    // The zip's index is damaged: said plainly, and the file closed (yauzl closes it with the zip).
    zip.close();
    return { skipped: "the zip is damaged; download the export again" };
  }
  return {
    entries: [...found.values()].map((entry) => ({ name: entry.fileName, bytes: entry.uncompressedSize })),
    chunks(name: string): AsyncIterable<Buffer> {
      const entry = found.get(name);
      if (!entry) throw new Error(`${name} isn't in the zip`);
      return {
        async *[Symbol.asyncIterator]() {
          // The library's own words ("invalid distance too far back") become the person's.
          try {
            const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => zip.openReadStream(entry, (error, opened) => (error ? reject(error) : resolve(opened!))));
            for await (const chunk of stream) yield chunk as Buffer;
          } catch {
            throw new Error("it's damaged in the zip; download the export again");
          }
        },
      };
    },
    close() {
      // yauzl closes the descriptor itself once the zip and its streams are done with it.
      zip.close();
    },
  };
}
