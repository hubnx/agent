// The files a Telegram message carries, and what is said for a message that is neither words nor such a file
// (docs/decisions/0.3-features.md › 1). Everything here comes from the message itself, so it is known before any
// download: a file refused by what Telegram says of it is never fetched (channels/attachments.ts › readClaimedFiles).

import { acceptedFilesLine, attachmentLimits, refusalBeforeReading } from "../attachments.ts";
import type { TelegramMessage, TelegramPhotoSize } from "./api.ts";

/** A file a message names: what Telegram says of it, before any fetch. */
export type NamedFile = { readonly fileId: string; readonly name: string; readonly mediaType: string; readonly size: number };

const pixels = (size: TelegramPhotoSize) => size.width * size.height;

/**
 * Telegram sends each photo in several sizes, smallest first: the largest whose longer side is within what the AI is
 * given (channels/attachment-rules.ts), or the smallest when every one is larger.
 */
export function photoSizeToRead(sizes: readonly TelegramPhotoSize[]): TelegramPhotoSize | null {
  const fitting = sizes.filter((size) => Math.max(size.width, size.height) <= attachmentLimits.pictureSide);
  const pool = fitting.length > 0 ? fitting : [...sizes].sort((a, b) => pixels(a) - pixels(b)).slice(0, 1);
  return pool.reduce<TelegramPhotoSize | null>((largest, size) => (largest === null || pixels(size) > pixels(largest) ? size : largest), null);
}

/** Telegram gives a photo no name: it is named for when it was sent, so two photos in a conversation never look the same. */
function photoName(message: TelegramMessage): string {
  const sent = new Date(message.date * 1000).toISOString();
  return `photo-${sent.slice(0, 10)}-${sent.slice(11, 19).replaceAll(":", "")}.jpg`;
}

/** The photo or the file a message carries, if any (a message holds at most one; an album is several messages). */
export function filesNamedBy(message: TelegramMessage): NamedFile[] {
  const photo = message.photo ? photoSizeToRead(message.photo) : null;
  // Photos are always JPEG (Telegram re-encodes every one it is sent as a photo).
  if (photo) return [{ fileId: photo.file_id, name: photoName(message), mediaType: "image/jpeg", size: photo.file_size ?? 0 }];
  const document = message.document;
  if (document) return [{ fileId: document.file_id, name: document.file_name ?? "file", mediaType: document.mime_type ?? "", size: document.file_size ?? 0 }];
  return [];
}

const otherKinds = `That kind of message isn't read yet: please type it. ${acceptedFilesLine}`;

/** The line for a message that carries neither words nor a photo or a file: a voice note, audio, a video, a sticker. */
export function notReadLine(message: TelegramMessage): string {
  // The same words as a voice note or audio sent as a file gets, whatever chat it came on.
  if (message.voice !== undefined || message.audio !== undefined) return refusalBeforeReading({ name: "voice note", mediaType: "audio/ogg", size: 0 }) ?? otherKinds;
  return otherKinds;
}
