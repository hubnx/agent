// The Memory screen's contents (docs/decisions/v1-step4.md › 4c), in words, in one place: every line hubnx Agent
// remembers with who wrote it, when and where from, SOUL.md's persona as its own part, and the changes, newest first,
// each with whether it can still be undone. Who wrote a line is read from the record of changes (changes.ts); a line
// with none was written by hand, or before the record began.

import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { calendarDate, calendarDayWords, describeWhen } from "../schedules/timing.ts";
import { calendarDay } from "../schedules/zoned.ts";
import { changedSince, forgetUndoDays, isForgottenMarker, readChanges, type MemoryChange, type MemoryLineFile } from "./changes.ts";
import { bare, memoryFolder, memoryLimits, readMemoryText, soulParts } from "./files.ts";

/** Where a line came from, for the screen to open: that day's Log, or the imports made. */
export type MemorySource = { readonly kind: "log"; readonly day: string } | { readonly kind: "imports" };

export type MemoryLineView = {
  readonly text: string;
  /** "hubnx Agent, in a conversation" · "From OpenClaw (USER.md, line 25)" · "You" · "Edited by you, or from before hubnx Agent kept track". */
  readonly who: string;
  /** "today at 8:22 PM"; null when nothing recorded it. */
  readonly when: string | null;
  readonly source: MemorySource | null;
};

export type MemoryChangeView = {
  readonly id: string;
  /** "You forgot “Sam rides a blue Trek”". */
  readonly words: string;
  readonly file: MemoryLineFile;
  readonly when: string;
  /** Undo offered; "undone" once it was; "no" for an undo itself, a line changed since or let go after 30 days. */
  readonly undo: "offered" | "undone" | "no";
  /** For a line forgotten: the last day it can be put back ("17 December"). */
  readonly until: string | null;
};

export type MemoryView = {
  readonly files: readonly {
    readonly file: MemoryLineFile;
    readonly title: string;
    readonly lines: readonly MemoryLineView[];
    /** "1,240 of 4,000 characters used". */
    readonly room: string;
    /** The file isn't text hubnx Agent can read for certain: none of it is shown or changed here. */
    readonly unreadable: boolean;
  }[];
  /** SOUL.md: who the assistant is. `fromSettings`: its name and way of talking set in Settings › Your assistant. */
  readonly persona: { readonly own: string; readonly fromSettings: string | null };
  /** hubnx Agent's notes, by day, newest first (decision 6): each line edited or forgotten like a memory line. */
  readonly notes: readonly { readonly file: MemoryLineFile; readonly title: string; readonly lines: readonly MemoryLineView[] }[];
  readonly changes: readonly MemoryChangeView[];
  /** Every change recorded; the list holds the newest, and every one still undoable (step 4's review, memory 4). */
  readonly changeCount: number;
  /** The record couldn't be read: who wrote each line isn't known now. */
  readonly recordUnreadable: boolean;
};

/** Each memory file as the person knows it, wherever the screen names one. */
export const memoryFileTitles: Readonly<Record<"USER.md" | "MEMORY.md", string>> = { "USER.md": "About you", "MEMORY.md": "Worth remembering" };

/** Each day's notes, newest first, its heading the day in words ("Monday, November 17"); a day that can't be read is left out. */
async function notesView(dataFolder: string, changes: readonly MemoryChange[], when: (at: string) => string, timeZone: string, now: Date): Promise<MemoryView["notes"]> {
  const days = (await readdir(join(memoryFolder(dataFolder), "notes")).catch(() => [] as string[])).filter((name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name)).sort().reverse();
  const today = calendarDay(now, timeZone);
  const notes: MemoryView["notes"][number][] = [];
  for (const name of days) {
    const file = `notes/${name}` as MemoryLineFile;
    const text = await readMemoryText(dataFolder, file);
    if (text === undefined || text === null) continue;
    // A note's lines: its list lines, never the day's heading.
    const lines = text.split("\n").filter((line) => /^\s*[-*]\s+/.test(line)).map(bare).filter((line) => line !== "");
    if (lines.length > 0) notes.push({ file, title: calendarDayWords(name.slice(0, 10), today), lines: lines.map((line) => lineView(file, line, changes, when, timeZone)) });
  }
  return notes;
}
/** How many changes the screen lists: the newest. */
const changesShown = 100;

export async function memoryView(dataFolder: string, options: { readonly timeZone: string; readonly now: Date }): Promise<MemoryView> {
  const { timeZone, now } = options;
  // The record unreadable is said, never the whole sheet failing: the files are the memory (step 4's review, memory 10).
  let recordUnreadable = false;
  const changes = await readChanges(dataFolder).catch((error: unknown) => {
    console.error(`surehand_memory_record_unreadable: ${error instanceof Error ? error.message : String(error)}`);
    recordUnreadable = true;
    return [] as MemoryChange[];
  });
  const texts = new Map(await Promise.all((["SOUL.md", "USER.md", "MEMORY.md"] as const).map(async (name) => [name, await readMemoryText(dataFolder, name)] as const)));
  const when = (at: string) => describeWhen(new Date(at), timeZone, now);
  const undone = new Set(changes.flatMap((change) => (change.undoes ? [change.undoes] : [])));
  const soul = soulParts(texts.get("SOUL.md") ?? "");
  const undo = (change: MemoryChange): MemoryChangeView["undo"] => (undone.has(change.id) ? "undone" : change.undoes !== null || isForgottenMarker(change.before) || isForgottenMarker(change.after) || changedSince(change, changes) ? "no" : "offered");
  const shown = changes.filter((change, index) => index >= changes.length - changesShown || undo(change) === "offered");
  return {
    files: (["USER.md", "MEMORY.md"] as const).map((file) => {
      const read = texts.get(file);
      const text = read ?? "";
      return {
        file,
        title: memoryFileTitles[file],
        lines: read === undefined ? [] : text.split("\n").map(bare).filter((line) => line !== "").map((line) => lineView(file, line, changes, when, timeZone)),
        room: `${text.length.toLocaleString("en")} of ${memoryLimits[file].toLocaleString("en")} characters used`,
        unreadable: read === undefined,
      };
    }),
    persona: { own: soul.own.trim(), fromSettings: soul.block },
    notes: await notesView(dataFolder, changes, when, timeZone, now),
    changes: shown.reverse().map((change) => ({
      id: change.id,
      words: changeWords(change),
      file: change.file,
      when: when(change.at),
      undo: undo(change),
      // A forget's line, and an edit's old words, can be put back until then (their record lets them go after).
      until: undo(change) === "offered" && change.before !== null ? calendarDate(new Date(Date.parse(change.at) + forgetUndoDays * 86_400_000), timeZone, now) : null,
    })),
    changeCount: changes.length,
    recordUnreadable,
  };
}

/** A line and its story: the newest change that wrote it, unless one since took it out (then it was written back by hand). */
function lineView(file: MemoryLineFile, text: string, changes: readonly MemoryChange[], when: (at: string) => string, timeZone: string): MemoryLineView {
  let last = changes.findLast((change) => change.file === file && (change.after === text || change.before === text));
  if (!last || last.after !== text) return { text, who: "Edited by you, or from before hubnx Agent kept track", when: null, source: null };
  // A line put back by Undo is the line it was: its story is the change that wrote it before the one undone.
  for (let guard = 0; last.undoes !== null && guard < 20; guard++) {
    const undone = changes.findIndex((change) => change.id === last!.undoes);
    const wrote = undone > 0 ? changes.slice(0, undone).findLast((change) => change.file === file && change.after === text) : undefined;
    if (!wrote) break;
    last = wrote;
  }
  const by = last.by;
  switch (by.kind) {
    case "surehand":
      return { text, who: "hubnx Agent, in a conversation", when: when(last.at), source: { kind: "log", day: calendarDay(new Date(last.at), timeZone) } };
    case "import":
      return { text, who: by.from ? `From ${by.source} (${by.from})` : `From ${by.source}`, when: when(last.at), source: { kind: "imports" } };
    case "import_undone":
      return { text, who: `Put back when the import from ${by.source} was undone`, when: when(last.at), source: { kind: "imports" } };
    case "you":
      return { text, who: "You", when: when(last.at), source: null };
  }
}

function changeWords(change: MemoryChange): string {
  const quoted = (text: string) => (isForgottenMarker(text) ? `a line (${text.slice(1, -1)}, no longer kept)` : `“${text}”`);
  const by = change.by;
  // An undo says what it did, never "again" (it may undo hubnx Agent's line, not one the person took out: memory 9c).
  if (change.undoes !== null) return change.after !== null ? `You put back ${quoted(change.after)}` : `You took out ${quoted(change.before ?? "")}`;
  if (by.kind === "import") return `Brought in from ${by.source}: ${quoted(change.after ?? change.before ?? "")}`;
  if (by.kind === "import_undone") return change.after === null ? `Undoing the import from ${by.source} took out ${quoted(change.before ?? "")}` : `Undoing the import from ${by.source} put back ${quoted(change.after)}`;
  const who = by.kind === "surehand" ? "hubnx Agent" : "You";
  if (change.before === null) return `${who} ${by.kind === "surehand" ? "remembered" : "added"} ${quoted(change.after ?? "")}`;
  if (change.after === null) return `${who} forgot ${quoted(change.before)}`;
  return `${who} changed ${quoted(change.before)} to ${quoted(change.after)}`;
}
