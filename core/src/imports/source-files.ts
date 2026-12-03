// Reading another program's files for an import, safely (docs/port/imports.md › 8). Nothing here changes the
// source or runs anything from it: a file is opened without following a link, only if it's a plain file and not
// too large; text must be UTF-8 to be text; JSON keys that would reach an object's prototype are dropped; a
// database is read from a copy, never in place. The one module that knows the json5 and yaml libraries and node:sqlite.

import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { mkdir, mkdtemp, open, readdir, rm, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import JSON5 from "json5";
import YAML from "yaml";

export type SourceRead =
  | { readonly kind: "text"; readonly text: string; readonly bytes: number; readonly fingerprint: string }
  /** Read, but not UTF-8: kept as it is, never read as text (a garbled import is worse than none: #168565). */
  | { readonly kind: "not_text"; readonly bytes: number; readonly fingerprint: string }
  /** Not read, and why, in plain words. */
  | { readonly kind: "skipped"; readonly reason: string };

/** The default largest file read as text: far past any memory or settings file, short of a database. */
export const largestTextBytes = 50_000_000;

/**
 * A hard link is the same file under a second name, maybe one outside the source (a key file): no link check or real
 * path can see where else it lives, so an import refuses any file with more than one name (the second review).
 */
export const hardLink = "it's a hard link, the same file as one that may be kept somewhere else; an import never reads one";

/** Opens a source file only as a plain file, never through a link; or says why not. */
async function openPlain(path: string, largestBytes: number): Promise<{ readonly file: FileHandle; readonly size: number } | { readonly kind: "skipped"; readonly reason: string }> {
  let file: FileHandle;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { kind: "skipped", reason: "it isn't there" };
    if (code === "ELOOP" || code === "EMLINK") return { kind: "skipped", reason: "it's a link to somewhere else, which an import never follows" };
    if (code === "EACCES" || code === "EPERM") return { kind: "skipped", reason: "this computer didn't allow reading it" };
    return { kind: "skipped", reason: `it couldn't be opened (${code ?? "an error"})` };
  }
  const info = await file.stat();
  const refusal = !info.isFile() ? "it isn't a plain file" : info.nlink > 1 ? hardLink : info.size > largestBytes ? `it's larger than ${Math.round(largestBytes / 1_000_000).toLocaleString("en")} MB` : null;
  if (refusal) {
    await file.close();
    return { kind: "skipped", reason: refusal };
  }
  return { file, size: info.size };
}

/**
 * Reads one file of a source: not through a link (a link could point anywhere, ~/.ssh included), not a special file
 * (a pipe would hang the read), not past `largestBytes`. With `copyTo`, the bytes read are also written there, so the
 * import's archive holds exactly what was read.
 */
export async function readSourceFile(path: string, options: { readonly largestBytes?: number; readonly copyTo?: string } = {}): Promise<SourceRead> {
  const opened = await openPlain(path, options.largestBytes ?? largestTextBytes);
  if ("kind" in opened) return opened;
  try {
    const bytes = Buffer.alloc(opened.size);
    let filled = 0;
    while (filled < bytes.length) {
      const { bytesRead } = await opened.file.read(bytes, filled, bytes.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    const read = bytes.subarray(0, filled);
    if (options.copyTo) await writePrivate(options.copyTo, read);
    const fingerprint = fingerprintOf(read);
    try {
      return { kind: "text", text: new TextDecoder("utf-8", { fatal: true }).decode(read), bytes: read.length, fingerprint };
    } catch {
      return { kind: "not_text", bytes: read.length, fingerprint };
    }
  } finally {
    await opened.file.close();
  }
}

/** Copies a source file of any size a megabyte at a time, as `readSourceFile` opens it; its size and fingerprint. */
export async function copySourceFile(path: string, to: string, largestBytes: number): Promise<{ readonly kind: "copied"; readonly bytes: number; readonly fingerprint: string } | { readonly kind: "skipped"; readonly reason: string }> {
  const opened = await openPlain(path, largestBytes);
  if ("kind" in opened) return opened;
  await mkdir(dirname(to), { recursive: true, mode: 0o700 });
  const copy = await open(to, "wx", 0o600);
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    const chunk = Buffer.alloc(1 << 20);
    for (;;) {
      const { bytesRead } = await opened.file.read(chunk, 0, chunk.length, bytes);
      if (bytesRead === 0) break;
      hash.update(chunk.subarray(0, bytesRead));
      await copy.write(chunk, 0, bytesRead);
      bytes += bytesRead;
    }
    await copy.sync();
  } finally {
    await copy.close();
    await opened.file.close();
  }
  return { kind: "copied", bytes, fingerprint: hash.digest("hex").slice(0, 32) };
}

/**
 * A small text file read at once (a setting such as Hermes's `active_profile`): opened without following a link, only
 * as a plain file of one name, never past `largestBytes`; null otherwise. A pipe or `/dev/zero` can't hang it.
 */
export function readSmallTextSync(path: string, largestBytes: number): string | null {
  let descriptor: number;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.nlink > 1 || info.size > largestBytes) return null;
    const bytes = Buffer.alloc(info.size);
    const read = readSync(descriptor, bytes, 0, bytes.length, 0);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, read));
  } catch {
    return null;
  } finally {
    closeSync(descriptor);
  }
}

export function fingerprintOf(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 32);
}

/** Written for this person only (the archive and kept files can hold private words). */
export async function writePrivate(path: string, bytes: Buffer | string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile(bytes);
    await file.sync();
  } finally {
    await file.close();
  }
}

export type FolderEntry = { readonly relative: string; readonly kind: "file" | "folder" | "link" | "other" };

/** What's in a folder, without following links, down to `deepest` levels and at most `most` entries. */
export async function listFolder(folder: string, options: { readonly deepest: number; readonly most: number }): Promise<{ readonly entries: readonly FolderEntry[]; readonly cut: boolean }> {
  const entries: FolderEntry[] = [];
  let cut = false;
  async function walk(relative: string, depth: number): Promise<void> {
    const found = await readdir(join(folder, relative), { withFileTypes: true }).catch(() => []);
    for (const entry of found.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entries.length >= options.most) {
        cut = true;
        return;
      }
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      const kind = entry.isSymbolicLink() ? "link" : entry.isDirectory() ? "folder" : entry.isFile() ? "file" : "other";
      entries.push({ relative: path, kind });
      if (kind === "folder" && depth < options.deepest) await walk(path, depth + 1);
    }
  }
  await walk("", 1);
  return { entries, cut };
}

const prototypeKeys = new Set(["__proto__", "constructor", "prototype"]);

export type Parsed = { readonly value: unknown; readonly droppedKeys: number } | { readonly failed: string };

/** JSON, with any key that could reach an object's prototype dropped and counted (OpenClaw's #103059). */
export function parseJson(text: string): Parsed {
  return parseWith((reviver) => JSON.parse(text, reviver) as unknown);
}

/** JSON5 (comments, trailing commas, unquoted keys: OpenClaw's settings), with the same guard. */
export function parseJson5(text: string): Parsed {
  return parseWith((reviver) => JSON5.parse(text, reviver) as unknown);
}

function parseWith(parse: (reviver: (key: string, value: unknown) => unknown) => unknown): Parsed {
  let droppedKeys = 0;
  try {
    const value = parse((key, value) => {
      if (prototypeKeys.has(key)) {
        droppedKeys++;
        return undefined;
      }
      return value;
    });
    return { value, droppedKeys };
  } catch (error) {
    // A broken file is a failure to report, never an empty one (`{}` read silently: OpenClaw's migrate-claude).
    return { failed: error instanceof Error ? error.message.split("\n")[0]! : "it isn't valid" };
  }
}

/** Lines of JSON, one object each: the ones that parse, and how many didn't. */
export function parseJsonLines(text: string): { readonly values: readonly unknown[]; readonly broken: number } {
  const values: unknown[] = [];
  let broken = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const parsed = parseJson(line);
    if ("failed" in parsed) broken++;
    else values.push(parsed.value);
  }
  return { values, broken };
}

/** A record's field when it's an object; for reading JSON whose shape isn't promised. */
export function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function textOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** The value at a path of keys, or undefined. */
export function at(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const key of path) current = objectOf(current)?.[key];
  return current;
}

/** A plain written value: not `${VAR}`, not a secret reference, not a marker for one. */
export function plainText(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  if (/\$\{[A-Z_][A-Z0-9_]*(?::-[^}]*)?\}|^\$[A-Z_][A-Z0-9_]*$|^(?:secretref-env|__env__):/.test(value)) return null;
  return value;
}

/** YAML (Hermes's settings), with the same guard as JSON: prototype keys dropped, a broken file a failure. */
export function parseYaml(text: string): Parsed {
  // YAML's keys can be numbers; the guard compares them as text. Aliases are capped by the library (100).
  return parseWith((reviver) => YAML.parse(text, (key: unknown, value: unknown) => reviver(String(key), value)) as unknown);
}

const largestDatabaseBytes = 20_000_000_000;

/**
 * A database read from a copy: the file and its `-wal` and `-shm` beside it (a live database's latest writes are in
 * the `-wal`), copied without following links into a folder of its own inside `scratch` (hubnx Agent's data folder: a
 * copy can hold keys, and one a crash leaves is removed by the next import), opened read-only, removed when closed.
 */
export async function openDatabaseCopy(path: string, scratch: string): Promise<{ readonly database: DatabaseSync; readonly bytes: number; readonly fingerprint: string; close(): Promise<void> } | { readonly skipped: string }> {
  await mkdir(scratch, { recursive: true, mode: 0o700 });
  const folder = await mkdtemp(join(scratch, "copy-"));
  const remove = () => rm(folder, { recursive: true, force: true });
  try {
    const main = await copySourceFile(path, join(folder, "copy.sqlite"), largestDatabaseBytes);
    if (main.kind === "skipped") {
      await remove();
      return { skipped: main.reason };
    }
    for (const suffix of ["-wal", "-shm"]) {
      const part = await copySourceFile(`${path}${suffix}`, join(folder, `copy.sqlite${suffix}`), largestDatabaseBytes);
      if (part.kind === "skipped" && part.reason !== "it isn't there") {
        await remove();
        return { skipped: `its ${suffix.slice(1)} file couldn't be read: ${part.reason}` };
      }
    }
    const database = new DatabaseSync(join(folder, "copy.sqlite"), { readOnly: true });
    return {
      database,
      bytes: main.bytes,
      fingerprint: main.fingerprint,
      async close() {
        database.close();
        await remove();
      },
    };
  } catch (error) {
    await remove();
    return { skipped: `it isn't a database hubnx Agent can read (${error instanceof Error ? error.message : String(error)})` };
  }
}
