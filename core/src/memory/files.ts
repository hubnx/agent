// Memory and persona as plain files the person reads and edits: `SOUL.md`, `USER.md`, `MEMORY.md` and
// `notes/YYYY-MM-DD.md` in their data folder's `memory/`. The files are the memory: no hidden record decides
// what's read (OpenClaw's can silence a file the person edited, #153426). The agent changes one line at a
// time, and a change to a line the person has since changed fails, so the person's edit always wins
// (docs/port/memory.md).
//
// The person's file is theirs: it's never changed when it can't be read for certain (an error other than
// "not there", text that isn't UTF-8), never cut, and written where a link points, not over the link
// (the memory review, 2026-11-13).

import { createHash } from "node:crypto";
import { mkdir, open, readdir, readFile, realpath, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { withFileLock } from "../safety/file-lock.ts";
import { appendChanges, changedSince, changesPath, isForgottenMarker, newChange, readChanges, withForgottenLetGo, type MemoryAuthor, type MemoryChange, type MemoryLineFile } from "./changes.ts";

export type MemoryFileName = "SOUL.md" | "USER.md" | "MEMORY.md";
export const memoryFileNames: readonly MemoryFileName[] = ["SOUL.md", "USER.md", "MEMORY.md"];

/** How much of each file is read into a conversation; the person sees how full each one is. */
export const memoryLimits: Readonly<Record<MemoryFileName, number>> = { "SOUL.md": 4_000, "USER.md": 4_000, "MEMORY.md": 12_000 };

export type MemoryFile = {
  readonly name: MemoryFileName;
  readonly text: string;
  readonly hash: string;
  /** Characters used against the file's limit, for "memory 60% full". */
  readonly share: number;
};

export function memoryFolder(dataFolder: string): string {
  return join(dataFolder, "memory");
}

/** Outside the memory folder, so a backup or import that copies the folder can never disturb a held lock. */
function memoryLock(dataFolder: string): string {
  return join(dataFolder, "locks", "memory.lock");
}

export async function readMemory(dataFolder: string): Promise<MemoryFile[]> {
  return Promise.all(
    memoryFileNames.map(async (name) => {
      const text = (await readText(join(memoryFolder(dataFolder), name))) ?? "";
      return { name, text, hash: hashOf(text), share: text.length / memoryLimits[name] };
    }),
  );
}

export function hashOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/**
 * The memory as a conversation reads it. A file past its limit is read up to the last whole line that fits,
 * with a note saying so, never cut in the middle of a line (OpenClaw drops a file's middle, unseen).
 */
export function memoryForPrompt(file: MemoryFile): string {
  const limit = memoryLimits[file.name];
  if (file.text.length <= limit) return file.text;
  const fits = file.text.slice(0, limit);
  return `${fits.slice(0, fits.lastIndexOf("\n") + 1)}\n[${file.name} is past its size, so the rest isn't read. Ask the person to tidy it.]`;
}

export function memorySection(files: readonly MemoryFile[]): string {
  const titles: Record<MemoryFileName, string> = {
    "SOUL.md": "Who you are (SOUL.md, written by the person)",
    "USER.md": "The person's standing instructions (USER.md)",
    "MEMORY.md": "Facts worth keeping (MEMORY.md)",
  };
  const parts = files.filter((file) => file.text.trim() !== "").map((file) => `### ${titles[file.name]}\n\n${memoryForPrompt(file).trim()}`);
  return parts.length === 0 ? "" : `## What you remember\n\nThe person can read and edit these files; where they disagree with anything else, they're right.\n\n${parts.join("\n\n")}`;
}

/** One line changed in `USER.md` or `MEMORY.md`. Never a whole file: the person may be editing it too. */
export type LineChange =
  | { readonly kind: "add"; readonly line: string }
  | { readonly kind: "replace"; readonly old: string; readonly new: string }
  | { readonly kind: "remove"; readonly line: string };

/** On failure, the file as it is now, so the agent sees the person's version (nothing reads it again mid-turn). */
/**
 * Why a line change didn't happen, for the person's own words on the Memory screen (`reason` is the AI's: step 4's
 * review, memory 9). `tooLongBy`: the characters past the file's room.
 */
export type LineProblem = "not_one_line" | "not_text" | "already_there" | "unchanged" | "changed_since" | "full";
export type LineChangeResult = { readonly done: true; readonly text: string; readonly changeId: string } | { readonly done: false; readonly reason: string; readonly problem: LineProblem; readonly current: string | null; readonly tooLongBy?: number };

/**
 * Changes one line, and records who changed it (`by`) in the same hold of the memory lock (changes.ts). `undoes`: the
 * change this one puts back.
 */
export async function changeLine(dataFolder: string, file: MemoryLineFile, change: LineChange, by: MemoryAuthor, options: { readonly undoes?: string; readonly now?: Date } = {}): Promise<LineChangeResult> {
  // One line means one line: text with a line break would write several, which a later "forget" of the
  // same text can't remove.
  const given = change.kind === "replace" ? [change.old, change.new] : [change.line];
  if (given.some((text) => bare(text) === "" || /[\r\n]/.test(text))) return { done: false, reason: "A memory line must be one non-empty line.", problem: "not_one_line", current: null };
  // The same words aren't a change: nothing is written or recorded, so a line's story stays its own (memory 3).
  if (change.kind === "replace" && bare(change.old) === bare(change.new)) return { done: false, reason: "That line already says that.", problem: "unchanged", current: null };
  const folder = memoryFolder(dataFolder);
  await mkdir(folder, { recursive: true });
  await mkdir(dirname(memoryLock(dataFolder)), { recursive: true });
  return withFileLock(memoryLock(dataFolder), () => changeLineHeld(dataFolder, file, change, by, options));
}

/** `changeLine` with the memory lock already held. */
async function changeLineHeld(dataFolder: string, file: MemoryLineFile, change: LineChange, by: MemoryAuthor, options: { readonly undoes?: string; readonly now?: Date }): Promise<LineChangeResult> {
  {
    const path = await realPath(join(memoryFolder(dataFolder), file));
    const before = await readText(path);
    if (before === undefined) return { done: false, reason: `${file} isn't plain UTF-8 text, so hubnx Agent won't change it. The person can save it as UTF-8.`, problem: "not_text", current: null };
    const lines = (before ?? "").split("\n");
    const at = (wanted: string) => lines.findIndex((line) => bare(line) === bare(wanted));
    let after: string[];
    let recorded: { readonly before: string | null; readonly after: string | null };
    switch (change.kind) {
      case "add": {
        if (at(change.line) !== -1) return { done: false, reason: `${file} already says that.`, problem: "already_there", current: before };
        const body = lines.at(-1) === "" ? lines.slice(0, -1) : lines;
        after = [...body, `- ${bare(change.line)}`, ""];
        recorded = { before: null, after: bare(change.line) };
        break;
      }
      case "replace": {
        const index = at(change.old);
        // The line was changed or removed since it was read, most likely by the person: their edit stands.
        if (index === -1) return { done: false, reason: `${file} no longer has that line; it was changed since. Its current text is below; use it.`, problem: "changed_since", current: before };
        after = lines.with(index, `- ${bare(change.new)}`);
        recorded = { before: bare(lines[index]!), after: bare(change.new) };
        break;
      }
      case "remove": {
        const index = at(change.line);
        if (index === -1) return { done: false, reason: `${file} no longer has that line; it was changed since. Its current text is below.`, problem: "changed_since", current: before };
        after = lines.toSpliced(index, 1);
        recorded = { before: bare(lines[index]!), after: null };
        break;
      }
    }
    const text = after.join("\n");
    // A line saved past the file's size would never be read: refused, so the person is asked to tidy first.
    if (change.kind !== "remove" && (file === "USER.md" || file === "MEMORY.md") && text.length > memoryLimits[file]) return { done: false, reason: `${file} is full: this needs ${(text.length - memoryLimits[file as "USER.md" | "MEMORY.md"]).toLocaleString("en")} characters more than it has room for; the person needs to tidy it before more is saved.`, problem: "full", current: before, tooLongBy: text.length - memoryLimits[file as "USER.md" | "MEMORY.md"] };
    await writeWhole(path, text);
    const record = newChange({ file, ...recorded, by, undoes: options.undoes ?? null }, options.now ?? new Date());
    await appendChanges(dataFolder, [record]);
    return { done: true, text, changeId: record.id };
  }
}

/** Undo's refusals are said to the person: each in plain words, never the AI's. */
export type UndoResult = { readonly done: true } | { readonly done: false; readonly reason: string };

/**
 * Puts back what a change replaced (the Memory screen's Changes › Undo), only while the line is as that change left
 * it; recorded as the person's change. A forgotten line can be put back for 30 days (changes.ts).
 */
export async function undoMemoryChange(dataFolder: string, id: string, now: Date = new Date()): Promise<UndoResult> {
  await mkdir(dirname(memoryLock(dataFolder)), { recursive: true });
  return withFileLock(memoryLock(dataFolder), async (): Promise<UndoResult> => {
    const changes = await readChanges(dataFolder);
    const change = changes.find((each) => each.id === id);
    if (!change) return { done: false, reason: "That change isn't in hubnx Agent's record." };
    if (change.undoes !== null) return { done: false, reason: "That was an undo itself: change the line on the Memory screen instead." };
    if (changes.some((each) => each.undoes === id)) return { done: false, reason: "That change was undone already." };
    if (isForgottenMarker(change.before) || isForgottenMarker(change.after)) return { done: false, reason: `It was forgotten more than 30 days ago, so it can't be put back.` };
    // A sheet drawn before a later change (from Telegram, a schedule, the command) can't undo over it (memory 2).
    if (changedSince(change, changes)) return { done: false, reason: "That line was changed since, so it's left as it is." };
    const back: LineChange = change.before === null ? { kind: "remove", line: change.after! } : change.after === null ? { kind: "add", line: change.before } : { kind: "replace", old: change.after, new: change.before };
    const result = await changeLineHeld(dataFolder, change.file, back, { kind: "you" }, { undoes: id, now });
    if (result.done) return { done: true };
    // Each refusal as it is (memory 9b): the person's later edit stands.
    const why: Record<LineProblem, string> = {
      not_one_line: "That line can't be put back as it is.",
      not_text: `${change.file} can't be read as text, so it's left as it is. Save it as UTF-8 in a text editor, then try again.`,
      already_there: "That line is back already.",
      unchanged: "That line already says that.",
      changed_since: "That line was changed since, so it's left as it is.",
      full: "There's no room for it now: remove a line you don't need, then try again.",
    };
    return { done: false, reason: why[result.problem] };
  });
}

/**
 * Lets go of lines forgotten more than 30 days ago: the record keeps "[forgotten on 17 November]" in their place
 * (v1-step4.md › Decided 3). Run at start and daily; writes only when something is let go.
 */
export async function letForgottenGo(dataFolder: string, now: Date, markerFor: (at: string) => string, dayOf: (at: Date) => string): Promise<number> {
  await mkdir(dirname(memoryLock(dataFolder)), { recursive: true });
  return withFileLock(memoryLock(dataFolder), async () => {
    const changes = await readChanges(dataFolder);
    if (changes.length === 0) return 0;
    // A file that can't be read for certain lets nothing of its go: every line might still be in it.
    const linesOf = async (file: MemoryLineFile) => {
      const text = await readText(join(memoryFolder(dataFolder), file)).catch(() => undefined);
      return text === undefined ? null : new Set((text ?? "").split("\n").map(bare).filter((line) => line !== ""));
    };
    const files = new Map<MemoryLineFile, ReadonlySet<string> | null>();
    for (const file of new Set(changes.map((change) => change.file))) files.set(file, await linesOf(file));
    const scrubbed = withForgottenLetGo(changes, files, now, markerFor, dayOf);
    if (scrubbed === null) return 0;
    await writeWhole(changesPath(dataFolder), scrubbed.map((change) => `${JSON.stringify(change)}\n`).join(""));
    return scrubbed.filter((change, index) => change.before !== changes[index]!.before || change.after !== changes[index]!.after).length;
  });
}

/** A memory file's text for the Memory screen: null when it isn't there, undefined when it can't be read as text. */
export async function readMemoryText(dataFolder: string, file: MemoryFileName | MemoryLineFile): Promise<string | null | undefined> {
  return readText(join(memoryFolder(dataFolder), file)).catch(() => undefined);
}

/** The record of changes, oldest first (changes.ts), for the Memory screen. */
export async function memoryChanges(dataFolder: string): Promise<readonly MemoryChange[]> {
  return readChanges(dataFolder);
}

/** `hash`: the file's fingerprint as this write left it, taken under the lock (an import's Undo compares it: I4). */
export type LinesAdded = { readonly done: true; readonly added: readonly string[]; readonly alreadyThere: readonly string[]; readonly hash: string } | { readonly done: false; readonly reason: string };

/**
 * Adds many lines in one write under the lock (an import's ticked lines): each one line, none twice, those already
 * there skipped; all or none, so a file never ends half-imported and over its size.
 */
export async function addLines(dataFolder: string, file: "USER.md" | "MEMORY.md", given: readonly string[], authorOf: (line: string) => MemoryAuthor, now: Date = new Date()): Promise<LinesAdded> {
  if (given.some((text) => bare(text) === "" || /[\r\n]/.test(text))) return { done: false, reason: "Each memory line must be one non-empty line." };
  const folder = memoryFolder(dataFolder);
  await mkdir(folder, { recursive: true });
  await mkdir(dirname(memoryLock(dataFolder)), { recursive: true });
  return withFileLock(memoryLock(dataFolder), async (): Promise<LinesAdded> => {
    const path = await realPath(join(folder, file));
    const before = await readText(path);
    if (before === undefined) return { done: false, reason: `${file} isn't plain UTF-8 text, so hubnx Agent won't change it. Save it as UTF-8, then try again.` };
    const lines = (before ?? "").split("\n");
    const present = new Set(lines.map(bare));
    const added: string[] = [];
    const alreadyThere: string[] = [];
    for (const line of given) {
      if (present.has(bare(line))) alreadyThere.push(line);
      else {
        present.add(bare(line));
        added.push(bare(line));
      }
    }
    if (added.length === 0) return { done: true, added, alreadyThere, hash: hashOf(before ?? "") };
    const body = lines.at(-1) === "" ? lines.slice(0, -1) : lines;
    const text = [...body, ...added.map((line) => `- ${line}`), ""].join("\n");
    if (text.length > memoryLimits[file]) return { done: false, reason: `These lines would make ${file} ${(text.length - memoryLimits[file]).toLocaleString("en")} characters longer than it can be: untick some, or tidy ${file} first.` };
    await writeWhole(path, text);
    const byLine = new Map(given.map((line) => [bare(line), line]));
    await appendChanges(dataFolder, added.map((line) => newChange({ file, before: null, after: line, by: authorOf(byLine.get(line) ?? line) }, now)));
    return { done: true, added, alreadyThere, hash: hashOf(text) };
  });
}

/** Replaces the persona with the person's chosen text (an import they ticked): `SOUL.md` is theirs to write, never the model's. */
export async function replacePersona(dataFolder: string, text: string): Promise<{ readonly done: true } | { readonly done: false; readonly reason: string }> {
  if (text.length > memoryLimits["SOUL.md"]) return { done: false, reason: `It's longer than a persona can be (${memoryLimits["SOUL.md"].toLocaleString("en")} characters).` };
  const folder = memoryFolder(dataFolder);
  await mkdir(folder, { recursive: true });
  await mkdir(dirname(memoryLock(dataFolder)), { recursive: true });
  return withFileLock(memoryLock(dataFolder), async () => {
    await writeWhole(await realPath(join(folder, "SOUL.md")), text);
    return { done: true } as const;
  });
}

// The block Settings › Your assistant keeps at the top of SOUL.md (running/assistant.ts): the name and the way of
// talking the person chose there, between two marker lines; everything else in SOUL.md is the person's own.
const personaBlockStart = "<!-- From Settings › Your assistant: change these lines there -->";
const personaBlockEnd = "<!-- End of what Settings › Your assistant sets -->";

/** SOUL.md's two parts: Settings' block (null when there's none) and the person's own lines. */
export function soulParts(text: string): { readonly block: string | null; readonly own: string } {
  const start = text.indexOf(personaBlockStart);
  const end = text.indexOf(personaBlockEnd);
  if (start === -1 || end < start) return { block: null, own: text };
  return { block: text.slice(start + personaBlockStart.length, end).trim(), own: `${text.slice(0, start)}${text.slice(end + personaBlockEnd.length)}` };
}

/** SOUL.md's block from Settings › Your assistant, as it is now; null when there's none. */
export async function personaBlockOf(dataFolder: string): Promise<string | null> {
  return soulParts((await readText(join(memoryFolder(dataFolder), "SOUL.md"))) ?? "").block;
}

/**
 * Writes SOUL.md's own part, everything but Settings' block, as `text` (a persona the person chose to bring over:
 * v1-step4.md › 4b), the block kept. Lines the person wrote there already are replaced only with their yes.
 */
export async function writePersonaOwn(dataFolder: string, text: string, options: { readonly replaceOwn: boolean }): Promise<{ readonly done: true; readonly hash: string } | "has_own"> {
  if (text.length > memoryLimits["SOUL.md"]) throw new Error(personaTooLong);
  const folder = memoryFolder(dataFolder);
  await mkdir(folder, { recursive: true });
  await mkdir(dirname(memoryLock(dataFolder)), { recursive: true });
  return withFileLock(memoryLock(dataFolder), async () => {
    const path = await realPath(join(folder, "SOUL.md"));
    const read = await readText(path);
    if (read === undefined) throw new Error("SOUL.md can't be read as text, so hubnx Agent left it as it is.");
    const current = read ?? "";
    const start = current.indexOf(personaBlockStart);
    const end = current.indexOf(personaBlockEnd);
    const block = start === -1 || end < start ? "" : current.slice(start, end + personaBlockEnd.length);
    const own = (block === "" ? current : `${current.slice(0, start)}${current.slice(end + personaBlockEnd.length)}`).trim();
    if (own !== "" && own !== text.trim() && !options.replaceOwn) return "has_own" as const;
    const next = block === "" ? `${text.trim()}\n` : `${block}\n\n${text.trim()}\n`;
    // Past SOUL.md's size, its end wouldn't be read: refused whole, never cut (step 4's review, I8).
    if (next.length > memoryLimits["SOUL.md"]) throw new Error(personaTooLong);
    await writeWhole(path, next);
    return { done: true as const, hash: hashOf(next) };
  });
}

const personaTooLong = `It's longer than a persona can be with your assistant's name and way of talking (${memoryLimits["SOUL.md"].toLocaleString("en")} characters in all): shorten it in a text editor first.`;

/** Whether a persona fits in SOUL.md beside Settings' block as it is now, so it's offered only where "Use it" works. */
export async function personaFits(dataFolder: string, text: string): Promise<boolean> {
  const block = soulParts((await readText(join(memoryFolder(dataFolder), "SOUL.md")).catch(() => null)) ?? "").block;
  const blockLength = block === null ? 0 : personaBlockStart.length + block.length + personaBlockEnd.length + 4;
  return text.trim().length + blockLength + 1 <= memoryLimits["SOUL.md"];
}

/** Writes SOUL.md's block (null removes it), every other line kept as the person wrote it, under the memory lock. */
export async function writePersonaBlock(dataFolder: string, block: string | null): Promise<void> {
  const folder = memoryFolder(dataFolder);
  await mkdir(folder, { recursive: true });
  await mkdir(dirname(memoryLock(dataFolder)), { recursive: true });
  await withFileLock(memoryLock(dataFolder), async () => {
    const path = await realPath(join(folder, "SOUL.md"));
    const read = await readText(path);
    // Not UTF-8: the person's file, in a form hubnx Agent can't keep whole, so it isn't touched.
    if (read === undefined) throw new Error("SOUL.md can't be read as text, so hubnx Agent left it as it is.");
    const text = read ?? "";
    const start = text.indexOf(personaBlockStart);
    const end = text.indexOf(personaBlockEnd);
    const rest = start === -1 || end < start ? text : `${text.slice(0, start)}${text.slice(end + personaBlockEnd.length)}`.replace(/^\n+/, "");
    const next = block === null ? rest : `${personaBlockStart}\n${block}\n${personaBlockEnd}\n${rest === "" ? "" : `\n${rest}`}`;
    if (next !== text) await writeWhole(path, next);
  });
}

/**
 * Puts a memory file back as it was (an import undone), under the memory lock and only if it's still as `expected`
 * says (a fingerprint from `hashOf`): an edit made since is never overwritten. `text` null: the file wasn't there.
 */
export async function restoreMemoryFile(dataFolder: string, file: MemoryFileName, text: string | null, expected: string, by: MemoryAuthor, now: Date = new Date()): Promise<boolean> {
  await mkdir(dirname(memoryLock(dataFolder)), { recursive: true });
  return withFileLock(memoryLock(dataFolder), async () => {
    const path = await realPath(join(memoryFolder(dataFolder), file));
    const read = await readText(path);
    // A file that isn't UTF-8 now was changed since: left alone.
    if (read === undefined) return false;
    const current = read ?? "";
    if (hashOf(current) !== expected) return false;
    if (text === null) await rm(path, { force: true });
    else if (text !== current) await writeWhole(path, text);
    if (file !== "SOUL.md") {
      // What putting it back removed and added, line by line, so each line's story stays whole.
      const linesOf = (body: string) => new Set(body.split("\n").map(bare).filter((line) => line !== ""));
      const was = linesOf(current);
      const is = linesOf(text ?? "");
      await appendChanges(dataFolder, [...[...was].filter((line) => !is.has(line)).map((line) => newChange({ file, before: line, after: null, by }, now)), ...[...is].filter((line) => !was.has(line)).map((line) => newChange({ file, before: null, after: line, by }, now))]);
    }
    return true;
  });
}

/**
 * Work that changes hubnx Agent's remembered words beyond the three files (forgetting a fact everywhere: running/forget.ts),
 * under the memory lock, so no memory write or record of one runs between its read and its write.
 */
export async function withMemoryLock<T>(dataFolder: string, work: () => Promise<T>): Promise<T> {
  await mkdir(dirname(memoryLock(dataFolder)), { recursive: true });
  return withFileLock(memoryLock(dataFolder), work);
}

/** A whole file written beside, on disk, then moved into place: never half-written. */
export async function writeWholeFile(path: string, text: string): Promise<void> {
  await writeWhole(await realPath(path), text);
}

/** Room left in a memory file, in characters, for a preview to show. */
export async function roomLeft(dataFolder: string, file: MemoryFileName): Promise<number> {
  const text = (await readText(join(memoryFolder(dataFolder), file)).catch(() => null)) ?? "";
  return Math.max(memoryLimits[file] - text.length, 0);
}

/** Appends to today's notes, in the person's time zone; under the memory lock, so two notes at once both stay. */
/** `by`: who wrote it, for the Memory screen's Notes (decision 6); the memory tool says its call. */
export async function appendNote(dataFolder: string, text: string, now: Date, timeZone: string, by?: MemoryAuthor): Promise<string> {
  if (bare(text) === "") throw new Error("A note can't be empty");
  const folder = join(memoryFolder(dataFolder), "notes");
  await mkdir(folder, { recursive: true });
  await mkdir(dirname(memoryLock(dataFolder)), { recursive: true });
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now); // YYYY-MM-DD
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, timeStyle: "short" }).format(now);
  await withFileLock(memoryLock(dataFolder), async () => {
    const path = await realPath(join(folder, `${day}.md`));
    const existing = await readText(path);
    if (existing === undefined) throw new Error(`notes/${day}.md isn't plain UTF-8 text, so hubnx Agent won't add to it`);
    // Appended, never rewritten: a hand edit to the same file made meanwhile is kept.
    const file = await open(path, "a", 0o600);
    try {
      await file.appendFile(`${existing === null ? `# ${day}\n\n` : ""}- ${time} ${text.replace(/\s+/g, " ").trim()}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    if (by) await appendChanges(dataFolder, [newChange({ file: `notes/${day}.md`, before: null, after: `${time} ${text.replace(/\s+/g, " ").trim()}`, by }, now)]);
  });
  return day;
}

/** The file's text; null when it isn't there; undefined when it isn't UTF-8. Any other failure is thrown, never read as empty. */
async function readText(path: string): Promise<string | null | undefined> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    // A file that couldn't be read (no permission, a disk error, an iCloud file not downloaded) is not an
    // empty one: treating it as empty would replace the person's whole file.
    throw error;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Where a link points, so the person's real file (say, in Dropbox) is the one changed, not replaced by a copy. */
async function realPath(path: string): Promise<string> {
  return realpath(path).catch(() => path);
}

/** The whole file, written beside, on disk, then moved into place. */
async function writeWhole(path: string, text: string): Promise<void> {
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    const file = await open(temporary, "w", 0o600);
    try {
      await file.writeFile(text);
      await file.sync();
    } finally {
      await file.close();
    }
    // A person's edit between the read and this move is the one race a plain file can't close; the window is
    // milliseconds, and the change it would undo is one line.
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** A memory line's words, without its list marker: how lines are compared, recorded and shown. */
export function bare(line: string): string {
  return line.replace(/^\s*[-*]\s+/, "").trim();
}

export type SearchHit = { readonly file: string; readonly line: string };

/**
 * Searches the notes and memory files on this computer, by keyword: words split by the system's word breaker,
 * single characters for Chinese, Japanese and Korean, accents and case ignored. Rare words count for more
 * than common ones ("the", "we"), so a question finds its subject. Free, offline, nothing sent anywhere. A
 * plain scan: a year of notes is a few megabytes; an index waits until a measurement says it's needed.
 */
export async function searchMemory(dataFolder: string, query: string, limit = 20): Promise<SearchHit[]> {
  const wanted = termsOf(query);
  if (wanted.length === 0) return [];
  const folder = memoryFolder(dataFolder);
  const notes = await readdir(join(folder, "notes")).catch(() => [] as string[]);
  const files = [...memoryFileNames.map((name) => ({ file: name, path: join(folder, name) })), ...notes.filter((name) => name.endsWith(".md")).sort().reverse().map((name) => ({ file: `notes/${name}`, path: join(folder, "notes", name) }))];
  const lines: { file: string; line: string; terms: Set<string> }[] = [];
  for (const { file, path } of files) {
    const text = (await readText(path).catch(() => null)) ?? "";
    for (const line of text.split("\n")) if (line.trim() !== "") lines.push({ file, line: line.trim(), terms: new Set(termsOf(line)) });
  }
  const linesWith = new Map(wanted.map((term) => [term, lines.filter((line) => line.terms.has(term)).length]));
  const scored = lines
    .map((line) => ({ ...line, score: wanted.reduce((sum, term) => (line.terms.has(term) ? sum + Math.log(1 + lines.length / linesWith.get(term)!) : sum), 0) }))
    .filter((line) => line.score > 0);
  // Best matches first; among equals, the newest notes first (the files were listed newest first).
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map(({ file, line }) => ({ file, line }));
}

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const cjkOrRest = new RegExp(`${cjk.source}|[^${cjk.source.slice(1, -1)}]+`, "gu");
// The system's own word breaker (ICU, built into Node): it splits Thai, Lao, Khmer and Burmese, written
// without spaces, into words, which splitting on spaces can't.
const words = new Intl.Segmenter("und", { granularity: "word" });

/** A text's search terms, by the one rule memory and imports both search with (described at `searchMemory`). */
export function termsOf(text: string): string[] {
  const terms: string[] = [];
  for (const { segment, isWordLike } of words.segment(text.normalize("NFC"))) {
    if (!isWordLike) continue;
    // "İstanbul’da", "Ann's": the name before the apostrophe is what's searched for.
    for (const part of segment.split(/['’ʼ]/u)) {
      // Case and accents ignored for Latin, Greek and Cyrillic (Turkish İ included); other scripts' marks
      // are part of their letters (Hindi, Thai) and kept.
      const folded = part.normalize("NFKD").toLowerCase().replace(/([\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}])\p{M}+/gu, "$1").normalize("NFC");
      // Chinese, Japanese and Korean are matched a character at a time, since a word breaker's guess at their
      // words differs between a question and a note; a Latin word inside them ("用Python写") stays a word.
      for (const run of folded.match(cjkOrRest) ?? []) {
        if (cjk.test(run) || run.length > 1 || /\p{N}/u.test(run)) terms.push(run);
      }
    }
  }
  return [...new Set(terms)];
}
