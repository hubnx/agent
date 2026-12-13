// Where a file the person sent is kept: in the files folder under "From chats/<date>/", named as sent, so the agent
// can use it again with its file tools (docs/decisions/0.3-features.md › 1: "an attachment is a file the agent can use
// again", never a second copy somewhere else). Everything here goes through the file tools' own path check
// (tools/folders.ts), so a saved file is only ever at a path those tools would let the agent read.
//
// The agent's sandboxed commands run with no card and can write in the files folder, so what lies at a saved path
// may no longer be what the person sent. A chip therefore opens only bytes that still match the SHA-256 recorded when
// the file was saved, and opens a fresh copy of them, never the file in the files folder (review of 0.3, finding 1).

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { calendarDay } from "../schedules/zoned.ts";
import { checkFolders, pathInTools, within, type Folders } from "../tools/folders.ts";
import { attachmentLimits, fileNameFor, opensWhenPressed, type Attachment } from "./attachment-rules.ts";

/** The folder in the files folder that every chat's attachments go under. */
export const attachmentsFolderName = "From chats";

/** What the thread records about a saved attachment, for the chip that opens it. */
export type SavedAttachment = {
  /** As the person sent it (made safe to show), whatever it was saved as. */
  readonly name: string;
  readonly size: number;
  readonly mediaType: string;
  /** Where it was saved, relative to the files folder: the same path the file tools take. */
  readonly savedPath: string;
  /** The SHA-256 of the bytes saved, in lowercase hex: a chip opens the file only while its bytes still match. */
  readonly sha256: string;
};

export type WhereToSave = { readonly toolsFolder: string; readonly dataFolder: string; readonly timeZone: string };

/** The most "(2)", "(3)" endings tried before giving up: a folder with this many of one name is something else's. */
const mostCopies = 1_000;

/**
 * Saves each file under `From chats/<date>/`, never over one already there: a second "report.pdf" is "report (2).pdf".
 * Throws, in words the person can read, when the folder can't be used; nothing is then left half-written.
 */
export async function saveAttachments(where: WhereToSave, files: readonly Attachment[], at: Date): Promise<SavedAttachment[]> {
  // Most messages carry no file, and then the folders are not so much as looked at.
  if (files.length === 0) return [];
  const folders = await checkFolders({ data: where.dataFolder, tools: where.toolsFolder });
  const saved: SavedAttachment[] = [];
  for (const file of files) saved.push(await saveOne(folders, file, join(attachmentsFolderName, calendarDay(at, where.timeZone))));
  return saved;
}

async function saveOne(folders: Folders, file: Attachment, folder: string): Promise<SavedAttachment> {
  const name = fileNameFor(file.name);
  // The file tools' own check on the folder, links followed: a "From chats" that is a link to somewhere else is refused,
  // not written through.
  const checked = await pathInTools(folders, folder);
  if (typeof checked === "string") throw new Error(`hubnx Agent can't keep the file: ${checked}`);
  await mkdir(checked.path, { recursive: true });
  for (let copy = 1; copy <= mostCopies; copy++) {
    const candidate = copy === 1 ? name : numbered(name, copy);
    const path = join(checked.path, candidate);
    let handle;
    try {
      // "wx" creates the file or fails: it never opens one that exists, and never follows a link left there.
      handle = await open(path, "wx", 0o644);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    try {
      await handle.writeFile(file.bytes);
    } finally {
      await handle.close();
    }
    // A folder swapped for a link between the check and the write: the file is taken back, not left outside.
    if (!within(await realpath(path), folders.tools)) {
      await rm(path, { force: true });
      throw new Error("hubnx Agent can't keep the file: its folder was changed while it was saved");
    }
    const found = await pathInTools(folders, join(folder, candidate));
    if (typeof found === "string") throw new Error(`hubnx Agent can't keep the file: ${found}`);
    return { name, size: file.bytes.length, mediaType: file.mediaType, savedPath: found.shown, sha256: sha256Of(file.bytes) };
  }
  throw new Error(`hubnx Agent can't keep the file: there are already ${mostCopies} files called ${name} in ${folder}`);
}

/** "report.pdf" as "report (2).pdf": the number goes before the ending, so the file still opens in the same program. */
function numbered(name: string, copy: number): string {
  const ending = extname(name);
  const stem = basename(name, ending);
  return `${stem} (${copy})${ending}`;
}

const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const notKeptFromAChat = "That file isn't one hubnx Agent kept from a chat, so it isn't opened.";
const changedSinceSent = "That file was changed after it was sent, so hubnx Agent won't open or show it.";

/** Where a press's fresh copies are written, relative to the data folder, which the agent's tools never reach. */
export const openedCopiesFolder = join("app", "opened");
/** A copy is kept a day, long enough for the program that opened it to be done with it. */
const copyKeptMs = 24 * 60 * 60 * 1_000;

/**
 * What pressing a saved file's chip does: open a fresh copy of a picture or a PDF, or show any other file in its folder.
 * `original` is the checked file in the files folder, which is what is shown (also when nothing here opens the copy).
 */
export type SavedFile = { readonly action: "open"; readonly copy: string; readonly original: string } | { readonly action: "show"; readonly original: string };

/**
 * What a thread's chip names, checked and ready, or why it can't be used. Only a file inside the files folder's "From
 * chats" ever is one, links followed (a link out of it is refused, as the file tools refuse it), and only while its bytes
 * still match the SHA-256 the thread recorded: the chip's entry comes from the window, which holds the thread as data, so
 * it is checked here, where the file is opened or shown, not where it was drawn.
 */
export async function savedAttachmentFile(where: Pick<WhereToSave, "toolsFolder" | "dataFolder">, saved: { readonly savedPath: unknown; readonly sha256: unknown }, now = new Date()): Promise<SavedFile | string> {
  const folders = await checkFolders({ data: where.dataFolder, tools: where.toolsFolder });
  const found = await pathInTools(folders, saved.savedPath);
  // One line whatever was wrong with the path: the file tools' own lines speak to the AI, not to the person who pressed a chip.
  if (typeof found === "string") return notKeptFromAChat;
  const attachments = await realpath(join(folders.tools, attachmentsFolderName)).catch(() => null);
  if (attachments === null || found.path === attachments || !within(found.path, attachments)) return notKeptFromAChat;
  const kind = await stat(found.path).catch(() => null);
  if (kind === null) return "That file is gone, so it can't be opened.";
  // A day's folder is inside From chats but is not a file we kept: opening a folder would show whatever sits in it.
  if (!kind.isFile()) return notKeptFromAChat;
  if (typeof saved.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(saved.sha256)) return notKeptFromAChat;
  const bytes = await bytesIfUnchanged(found.path, saved.sha256);
  if (bytes === null) {
    console.error(`surehand_attachment_changed: ${saved.savedPath as string}`);
    return changedSinceSent;
  }
  if (!opensWhenPressed(basename(found.path))) return { action: "show", original: found.path };
  const copy = await writeFreshCopy(where.dataFolder, basename(found.path), bytes, now);
  return { action: "open", copy, original: found.path };
}

/** The file's bytes when their SHA-256 is `sha256`; null when not, or when the file is bigger than any message may carry (never read whole). */
async function bytesIfUnchanged(path: string, sha256: string): Promise<Buffer | null> {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    if (size > attachmentLimits.fileBytes) return null;
    // One byte more than the size seen: a file that grew since is read no further and is not a match.
    const buffer = Buffer.alloc(size + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, bytesRead);
    return sha256Of(bytes) === sha256 ? bytes : null;
  } finally {
    await handle.close();
  }
}

/**
 * `bytes` written to a file of their own in a folder of their own, and the older copies cleared. A plain write of the
 * bytes alone, so nothing of the original comes with it: not its extended attributes (macOS's per-file "Open with"),
 * not its mode.
 */
async function writeFreshCopy(dataFolder: string, name: string, bytes: Buffer, now: Date): Promise<string> {
  const copies = join(dataFolder, openedCopiesFolder);
  await mkdir(copies, { recursive: true, mode: 0o700 });
  await removeOldCopies(copies, now);
  const folder = await mkdtemp(join(copies, "copy-"));
  const copy = join(folder, name);
  await writeFile(copy, bytes, { flag: "wx", mode: 0o600 });
  return copy;
}

async function removeOldCopies(copies: string, now: Date): Promise<void> {
  for (const entry of await readdir(copies)) {
    const folder = join(copies, entry);
    const old = await stat(folder).then((made) => now.getTime() - made.mtimeMs > copyKeptMs).catch(() => false);
    if (old) await rm(folder, { recursive: true, force: true }).catch((error: unknown) => console.error(`surehand_opened_copy_not_removed: ${String(error)}`));
  }
}
