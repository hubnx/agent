// The files the window sends (with a message, or to be prepared), checked as what they are: data from a page, never trusted to have
// the shape its type says (the same edge check the card's answer gets, core/src/channels/app/channel.ts › choiceOffered).
// What can be done with each file, and the line for one that can't, is the core's (channels/attachments.ts), not here.
import type { Attachment } from "@surehand/core/channels/attachment-rules";

/** A page sending more than this is not the window: its own limit is five (attachment-rules.ts), and the core refuses the extra. */
const mostFilesAWindowSends = 50;

/** The files, or an error in plain words for a request that isn't the window's. `undefined`: none were sent. */
export function filesFromWindow(files: unknown): Attachment[] {
  if (files === undefined) return [];
  if (!Array.isArray(files) || files.length > mostFilesAWindowSends) throw new Error("The window's files weren't in a form hubnx Agent can read.");
  return files.map((each: unknown): Attachment => {
    const file = each as { name?: unknown; mediaType?: unknown; bytes?: unknown } | null;
    if (typeof file !== "object" || file === null || typeof file.name !== "string" || typeof file.mediaType !== "string" || !(file.bytes instanceof Uint8Array)) throw new Error("The window's files weren't in a form hubnx Agent can read.");
    return { name: file.name, mediaType: file.mediaType, bytes: file.bytes };
  });
}
