// Who changed each memory line, and when (docs/decisions/v1-step4.md › 4c): one record per change, kept beside the
// files in `memory/changes.jsonl` and written under the memory lock with the change itself (files.ts). The files stay
// the memory: the record only says where a line came from, and lets a change be undone. A line forgotten is kept here
// for Undo for 30 days, then replaced by "[forgotten on 17 November]" (v1-step4.md › Decided 3: a forgotten fact
// kept forever in a hidden record is the "delete doesn't mean delete" trap).

import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

export type MemoryAuthor =
  /** The memory tool, in a conversation: its tool call, found in that day's Log. */
  | { readonly kind: "surehand"; readonly callId: string }
  /** An import: which, and the place in the other app the line came from ("USER.md, line 25"). */
  | { readonly kind: "import"; readonly importId: string; readonly source: string; readonly from: string }
  /** An import undone, putting memory back as it was. */
  | { readonly kind: "import_undone"; readonly importId: string; readonly source: string }
  /** The person, on the Memory screen. */
  | { readonly kind: "you" };

/** A file of lines the Memory screen shows and changes: the two memory files, and a day's notes (decision 6). */
export type MemoryLineFile = "USER.md" | "MEMORY.md" | `notes/${string}.md`;

/** Whether a file named by a record or the window is one of those, never anything else in the data folder. */
export function isMemoryLineFile(file: unknown): file is MemoryLineFile {
  return typeof file === "string" && /^(USER\.md|MEMORY\.md|notes\/\d{4}-\d{2}-\d{2}\.md)$/.test(file);
}

export type MemoryChange = {
  readonly id: string;
  readonly at: string;
  readonly file: MemoryLineFile;
  /** The line it replaced or removed, as written (without its list marker); null for a line added. */
  readonly before: string | null;
  /** The line it added; null for one removed. */
  readonly after: string | null;
  readonly by: MemoryAuthor;
  /** The change this one undid. */
  readonly undoes: string | null;
};

/** How long a forgotten line can be put back before the record lets it go. */
export const forgetUndoDays = 30;

export function changesPath(dataFolder: string): string {
  return join(dataFolder, "memory", "changes.jsonl");
}

/** A record made now, for a change about to be written. */
export function newChange(change: Omit<MemoryChange, "id" | "at" | "undoes"> & { readonly undoes?: string | null }, now: Date): MemoryChange {
  return { id: `c-${now.getTime().toString(36)}-${randomUUID().slice(0, 8)}`, at: now.toISOString(), undoes: null, ...change };
}

/**
 * Appends records; called under the memory lock, after the file's change is written. A record that can't be written
 * leaves the line shown as "edited by you, or from before": said in the log, never failing the change made (the file
 * is the memory; the record is a note about it).
 */
export async function appendChanges(dataFolder: string, changes: readonly MemoryChange[]): Promise<void> {
  if (changes.length === 0) return;
  try {
    await mkdir(join(dataFolder, "memory"), { recursive: true });
    // A record cut short by a crash has no line end: the next one starts on a line of its own, never glued to it
    // (step 4's review, memory 6).
    const size = (await stat(changesPath(dataFolder)).catch(() => null))?.size ?? 0;
    const file = await open(changesPath(dataFolder), size > 0 ? "a+" : "a", 0o600);
    try {
      const last = size > 0 ? (await file.read(Buffer.alloc(1), 0, 1, size - 1)).buffer.toString("utf8", 0, 1) : "\n";
      await file.appendFile(`${last === "\n" ? "" : "\n"}${changes.map((change) => `${JSON.stringify(change)}\n`).join("")}`);
      await file.sync();
    } finally {
      await file.close();
    }
  } catch (error) {
    console.error(`surehand_memory_change_record_failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Every change recorded, oldest first; a line that isn't a whole record (a crash mid-write) is skipped and said. */
export async function readChanges(dataFolder: string): Promise<MemoryChange[]> {
  const text = await readFile(changesPath(dataFolder), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const changes: MemoryChange[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const parsed = JSON.parse(line) as MemoryChange;
      // A record that doesn't say who made it can't tell a line's story: skipped, never the whole sheet failing.
      const by = parsed.by as { kind?: unknown } | undefined;
      if (typeof parsed.id === "string" && typeof parsed.at === "string" && isMemoryLineFile(parsed.file) && typeof by?.kind === "string" && ["surehand", "import", "import_undone", "you"].includes(by.kind)) changes.push(parsed);
    } catch {
      console.error("memory_change_record_unreadable: a line of memory/changes.jsonl isn't a whole record; skipped");
    }
  }
  return changes;
}

/** The record's words for a forgotten line: no trace of what it said. */
export function forgottenMarker(onDay: string): string {
  return `[forgotten on ${onDay}]`;
}

export function isForgottenMarker(text: string | null): boolean {
  return text !== null && /^\[forgotten on [^\]]+\]$/.test(text);
}

/** A later change touched its line: only each line's newest change can be undone (the screen and the core alike). */
export function changedSince(change: MemoryChange, changes: readonly MemoryChange[]): boolean {
  const texts = [change.before, change.after].filter((text): text is string => text !== null);
  return changes.slice(changes.indexOf(change) + 1).some((later) => later.file === change.file && texts.some((text) => later.before === text || later.after === text));
}

/**
 * The record with every trace of a line no longer in memory replaced by its marker, once its last change is more than
 * 30 days old by the calendar (`dayOf`: an instant's day in the person's zone, "2026-11-17"): a forget made on 17
 * November can be undone all of 17 December (step 4's review, memory 7). That covers a line removed by hand too (its
 * last recorded change wrote it; the record never saw it go: memory 1), and an edit's old words. `current`: each
 * file's lines now, null for a file that couldn't be read (nothing in it is let go). Returns null when nothing changes.
 */
export function withForgottenLetGo(changes: readonly MemoryChange[], current: ReadonlyMap<MemoryLineFile, ReadonlySet<string> | null>, now: Date, markerFor: (at: string) => string, dayOf: (at: Date) => string): MemoryChange[] | null {
  const today = dayOf(now);
  const pastUndo = (at: string) => dayOf(new Date(Date.parse(at) + forgetUndoDays * 86_400_000)) < today;
  // Each line's last change: a line removed whose last change is that removal, long enough ago, and not in its file.
  const last = new Map<string, MemoryChange>();
  for (const change of changes) {
    for (const text of [change.before, change.after]) if (text !== null && !isForgottenMarker(text)) last.set(`${change.file}\n${text}`, change);
  }
  const letGo = new Map<string, string>();
  for (const [key, change] of last) {
    const [file, text] = key.split("\n") as [MemoryLineFile, string];
    const lines = current.get(file);
    // A file not read (or unreadable) lets nothing of its go.
    if (lines !== undefined && lines !== null && !lines.has(text) && pastUndo(change.at)) letGo.set(key, markerFor(change.at));
  }
  if (letGo.size === 0) return null;
  const scrub = (file: MemoryLineFile, text: string | null) => (text === null ? null : (letGo.get(`${file}\n${text}`) ?? text));
  return changes.map((change) => ({ ...change, before: scrub(change.file, change.before), after: scrub(change.file, change.after) }));
}
