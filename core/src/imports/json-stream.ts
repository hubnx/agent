// A JSON list read one element at a time, from a file of any size (docs/port/imports.md › 8: exports streamed). An
// older ChatGPT `conversations.json` can pass the longest string Node can hold (about 512 MB), so it can't be read
// whole: the bytes are scanned once, strings and nesting tracked, and each top-level element parsed on its own.

import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { hardLink, parseJson } from "./source-files.ts";

const largestElementBytes = 100_000_000;

const isSpace = (byte: number) => byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09;

/** A file's bytes a read at a time, opened as an import opens anything: no link followed, only a plain file. */
export async function* fileChunks(path: string, chunkBytes = 1 << 20): AsyncGenerator<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("it isn't a plain file");
    if (info.nlink > 1) throw new Error(hardLink);
    const chunk = Buffer.alloc(chunkBytes);
    for (let position = 0; ; ) {
      const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
      if (bytesRead === 0) return;
      position += bytesRead;
      // A copy: the read buffer is reused for the next read.
      yield Buffer.from(chunk.subarray(0, bytesRead));
    }
  } finally {
    await file.close();
  }
}

/**
 * Each element of a top-level JSON list, parsed, in order, from bytes as they come (a file, or a file inside a zip);
 * `null` for an element that isn't valid JSON or UTF-8 (the caller counts it). Throws, in plain words, when the bytes
 * aren't a JSON list.
 */
export async function* listElements(chunks: AsyncIterable<Buffer>, options: { readonly largestElementBytes?: number } = {}): AsyncGenerator<unknown> {
  // One conversation past this is a file whose closing brace is missing: the rest of it would be held as one.
  const largest = options.largestElementBytes ?? largestElementBytes;
  let listOpen = false;
  let held = 0;
  // A closing brace with nothing open: this element is damaged; reading picks up again at the next one.
  let damaged = false;
  // The list's closing bracket was read: anything but spaces after it means it closed too early (damage).
  let ended = false;
  let depth = 0;
  let inString = false;
  let escaped = false;
  // Inside an element: its bytes from earlier chunks, and where in this chunk they continue from.
  let collecting = false;
  let pieces: Buffer[] = [];
  for await (const bytes of chunks) {
    let from = 0;
    for (let index = 0; index < bytes.length; index++) {
      const byte = bytes[index]!;
      if (ended) {
        if (!isSpace(byte)) throw new Error("its list closes before its end, which means it's damaged; download it again");
        continue;
      }
      if (!listOpen) {
        if (byte === 0x5b) listOpen = true;
        // Spaces and a byte-order mark may come first; anything else means this isn't a list.
        else if (!isSpace(byte) && byte !== 0xef && byte !== 0xbb && byte !== 0xbf) throw new Error("it isn't a JSON list");
        continue;
      }
      if (inString) {
        if (escaped) escaped = false;
        else if (byte === 0x5c) escaped = true;
        else if (byte === 0x22) inString = false;
        continue;
      }
      if (depth === 0 && (byte === 0x2c || byte === 0x5d)) {
        if (collecting) {
          pieces.push(bytes.subarray(from, index));
          yield damaged ? null : parsedOrNull(Buffer.concat(pieces));
          pieces = [];
          held = 0;
          collecting = false;
          damaged = false;
        }
        if (byte === 0x5d) ended = true;
        continue;
      }
      if (depth === 0 && !collecting && !isSpace(byte)) {
        collecting = true;
        from = index;
      }
      if (byte === 0x22) inString = true;
      else if (byte === 0x7b || byte === 0x5b) depth++;
      else if (byte === 0x7d) {
        if (depth === 0) damaged = true;
        else depth--;
      } else if (byte === 0x5d) depth--;
    }
    // The element runs on into the next chunk.
    if (collecting) {
      pieces.push(bytes.subarray(from));
      held += bytes.length - from;
      if (held > largest) throw new Error(`one entry in it is over ${Math.round(largest / 1_000_000)} MB, which means the file is damaged (a closing bracket is missing); download it again`);
    }
  }
  if (ended) return;
  throw new Error(listOpen ? "the list ends before its closing bracket" : "it's empty");
}

function parsedOrNull(bytes: Buffer): unknown {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const parsed = parseJson(text.trim());
  return "failed" in parsed ? null : parsed.value;
}

/**
 * Lines of JSON from bytes as they come (a transcript of any size): each parsed, `null` for one that isn't valid. A
 * long line is gathered as its chunks and joined once, never copied over and over as it grows.
 */
export async function* jsonLines(chunks: AsyncIterable<Buffer>): AsyncGenerator<unknown> {
  let pending: Buffer[] = [];
  for await (const chunk of chunks) {
    let start = 0;
    for (let end = chunk.indexOf(0x0a); end !== -1; end = chunk.indexOf(0x0a, start)) {
      pending.push(chunk.subarray(start, end));
      const line = pending.length === 1 ? pending[0]! : Buffer.concat(pending);
      pending = [];
      start = end + 1;
      if (line.toString("utf8").trim() !== "") yield parsedOrNull(line);
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  }
  const rest = Buffer.concat(pending);
  if (rest.toString("utf8").trim() !== "") yield parsedOrNull(rest);
}
