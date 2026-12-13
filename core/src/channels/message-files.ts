// What a chat message's files come to, the same on every chat channel (Telegram, Discord): read for the AI by the claims
// the chat gave before any download (attachments.ts), kept in the files folder (saved-attachments.ts), and the
// plain lines the person is told for what wasn't taken. A channel only says how its own chat names and fetches a file.

import type { UserPart } from "../models/index.ts";
import { outsideContentNaming, readClaimedFiles, type ClaimedFile, type ReadingOptions } from "./attachments.ts";
import { saveAttachments, type WhereToSave } from "./saved-attachments.ts";

/** What a message's files came to: what the AI is given, the plain lines for the person, and the names of those taken. */
export type FilesRead = {
  readonly parts: readonly UserPart[];
  readonly outsideContent: string | null;
  /** One line for the files that weren't taken; null when none were refused. */
  readonly refusal: string | null;
  /** One line when the files were read but couldn't be kept in the files folder. */
  readonly notKept: string | null;
  readonly takenNames: readonly string[];
  /** A file arrived and reading it failed: the chat marks the message handled at once, so the next start doesn't read it again. */
  readonly readFailed: boolean;
};

export const noFiles: FilesRead = { parts: [], outsideContent: null, refusal: null, notKept: null, takenNames: [], readFailed: false };

/** Said for a forwarded message's files, whose words still go on as someone else's: a file is read only when the person sends it. */
export const forwardedFilesNotRead = "hubnx Agent doesn't read files inside a forwarded message: send the file itself.";

/**
 * Reads the files a message names for the AI and keeps each one it took under "From chats". A file refused by its claim, or
 * past the fifth, is never fetched. A file that can't be kept is said, never silent: the AI still has it for this message.
 */
export async function readAndKeepFiles(claimed: readonly ClaimedFile[], options: { readonly reading: ReadingOptions; readonly where: WhereToSave; readonly at: Date }): Promise<FilesRead> {
  if (claimed.length === 0) return noFiles;
  const read = await readClaimedFiles(claimed, options.reading);
  let notKept: string | null = null;
  try {
    await saveAttachments(options.where, read.taken, options.at);
  } catch (error) {
    // The AI still has the files in this message; only the copy for later is missing, and the person is told.
    const why = error instanceof Error ? error.message : "hubnx Agent couldn't keep the files";
    console.error(`surehand_attachment_not_saved: ${why}`);
    notKept = `${why.replace(/\.$/, "")}. They were read for this message, but hubnx Agent can't open them again later.`;
  }
  return { parts: read.parts, outsideContent: read.outsideContent, refusal: read.refusal, notKept, takenNames: read.taken.map((file) => file.name), readFailed: read.readFailed };
}

/**
 * The first part of what the AI is given: always words, for the window and the task's name (a file's own opening line
 * isn't what the person said). A file sent with no words is shown as "Sent the file “x”."
 */
export function firstPartOf(shown: string, read: FilesRead): UserPart {
  return { type: "text", text: shown !== "" ? shown : `Sent ${outsideContentNaming(read.takenNames) ?? "a file"}.` };
}

/** A forwarded message's words, as the first part of what the AI is given: marked, so they are never taken for the person's own. */
export function forwardedPart(shown: string, named: string): UserPart {
  return { type: "text", text: shown, cameFrom: { kind: "forwarded message", named } };
}
