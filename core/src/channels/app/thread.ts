// What the app's window shows: every message and card of the person's conversation, on any channel, kept as JSON
// Lines in the data folder (`app/thread.jsonl`), only ever appended. The session log is what the model sees; this is
// what the person saw, hubnx Agent's own notices included, so the window reopens on the same thread.

import { appendFile, mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import type { AskedCard } from "../../agent/guard.ts";
import type { CardOutcome, Receipt } from "../channel.ts";
import type { SavedAttachment } from "../saved-attachments.ts";

/**
 * A card as the window shows it: the asked card without the tool's inner name. `setsSchedule`: it sets up, changes or
 * resumes a schedule, so its yes is one to that schedule's notices too (app/src/window/main.ts).
 */
export type CardView = Omit<AskedCard, "tool"> & { readonly setsSchedule?: true };

export type ThreadEntry =
  /**
   * `via`: the channel it was said on when that wasn't the window ("Telegram"); null for the window's own.
   * `receipt`: under a reply in a turn that acted. `attachments`: the files that came with the person's words, saved
   * in the files folder: the window shows each as a chip that opens the file.
   */
  | { readonly kind: "message"; readonly id: string; readonly at: string; readonly by: "person" | "surehand"; readonly text: string; readonly via: string | null; readonly receipt?: Receipt; readonly attachments?: readonly SavedAttachment[] }
  /**
   * `ended` is null while the card waits for the person, then what came of it (it may change once more: running, then
   * done). `answeredOn`: the channel it was answered on, when it was shown on more than one.
   */
  | { readonly kind: "card"; readonly id: string; readonly at: string; readonly card: CardView; readonly ended: CardOutcome | null; readonly answeredOn?: string }
  /** Where the person started fresh (/new, "Start fresh"), or switched the AI (`switched`, and whether it handed over). */
  | { readonly kind: "fresh_start"; readonly id: string; readonly at: string; readonly switched?: { readonly ai: string; readonly handedOver: boolean } }
  /** Something the app itself says in the thread, between messages: the restart a security update made (step 6). */
  | { readonly kind: "notice"; readonly id: string; readonly at: string; readonly text: string };

type ThreadLine =
  | Extract<ThreadEntry, { kind: "message" | "fresh_start" | "notice" }>
  | { readonly kind: "card"; readonly id: string; readonly at: string; readonly card: CardView }
  | { readonly kind: "card_ended"; readonly id: string; readonly at: string; readonly ended: CardOutcome; readonly answeredOn?: string };

/** How much of the end of the file the window reads when it opens: about a thousand messages. */
const tailBytes = 1024 * 1024;

export function threadFile(dataFolder: string) {
  const folder = join(dataFolder, "app");
  const path = join(folder, "thread.jsonl");
  // One write after another, so lines never interleave.
  let writing: Promise<void> = Promise.resolve();
  let made = false;

  function append(line: ThreadLine): Promise<void> {
    const write = writing.then(async () => {
      if (!made) await mkdir(folder, { recursive: true, mode: 0o700 });
      made = true;
      await appendFile(path, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    });
    // A failed write is the caller's to say; the next one still runs.
    writing = write.catch(() => undefined);
    return write;
  }

  return {
    append,
    /**
     * The thread's latest entries, oldest first. `waiting` says which cards still wait; any other card left waiting
     * was cut off by a close, and one left running may have partly happened.
     */
    async latest(state: { readonly waiting: (id: string) => boolean; readonly settling: (id: string) => boolean }): Promise<ThreadEntry[]> {
      await writing;
      const entries = new Map<string, ThreadEntry>();
      for (const line of await readTail(path, tailBytes)) {
        if (line.kind === "card_ended") {
          const card = entries.get(line.id);
          if (card?.kind === "card") entries.set(line.id, { ...card, ended: line.ended, ...(line.answeredOn ? { answeredOn: line.answeredOn } : {}) });
        } else entries.set(line.id, line.kind === "card" ? { ...line, ended: null } : line);
      }
      // Asked now, after reading: a card asked while the file was read is waiting, not cut off (step 1's review,
      // finding 7).
      return [...entries.values()].map((entry) => {
        if (entry.kind !== "card" || state.waiting(entry.id)) return entry;
        // Settled lines are written as things happen; one never settled was cut off by a close or a crash.
        if (entry.ended === null) return { ...entry, ended: { kind: "closed" } };
        return entry.ended.kind === "running" && !state.settling(entry.id) ? { ...entry, ended: { kind: "may_have_run" } } : entry;
      });
    },
    /** Every write asked for so far has landed. */
    settled: () => writing,
    /** Ends a last line a crash cut short, so the next entry isn't joined to it and lost with it. */
    async endCutLine(): Promise<void> {
      let file;
      try {
        file = await open(path, "r");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      try {
        const { size } = await file.stat();
        if (size === 0) return;
        const last = Buffer.alloc(1);
        await file.read(last, 0, 1, size - 1);
        if (last[0] !== 0x0a) await appendFile(path, "\n");
      } finally {
        await file.close();
      }
    },
  };
}

/** The file's last whole lines within `bytes`; a line a crash cut short is skipped. */
async function readTail(path: string, bytes: number): Promise<ThreadLine[]> {
  let file;
  try {
    file = await open(path, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  try {
    const { size } = await file.stat();
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    await file.read(buffer, 0, buffer.length, start);
    const text = buffer.toString("utf8");
    // Started mid-line: the first part belongs to a line before the tail.
    const lines = (start > 0 ? text.slice(text.indexOf("\n") + 1) : text).split("\n");
    return lines.flatMap((line) => {
      if (line.trim() === "") return [];
      try {
        return [JSON.parse(line) as ThreadLine];
      } catch {
        return [];
      }
    });
  } finally {
    await file.close();
  }
}
