// What a file may be to be sent with a message, and the plain lines for one that can't be (docs/decisions/0.3-features.md
// › 1). Apart from `attachments.ts` (which reads a file for the AI, and carries the PDF reader with it) so the app's
// window and main process can say the same lines without bundling that reader: this module imports nothing.

/** A file as every channel hands it over: its bytes, the name it was sent under and the type its sender claimed. */
export type Attachment = { readonly name: string; readonly mediaType: string; readonly bytes: Uint8Array };

const megabyte = 1024 * 1024;

/** Every limit in one place: the plain lines and the checks both read these. */
export const attachmentLimits = {
  /** Telegram's own limit for what a bot may download. */
  fileBytes: 20 * megabyte,
  filesPerMessage: 5,
  /** Over this the AI services refuse a picture (Anthropic's limit; OpenAI's is larger). */
  pictureBytes: 5 * megabyte,
  /** The longer side of a picture, as the window scales its own and Telegram's photo sizes are picked. */
  pictureSide: 2048,
  /** The most a picture may be on a side, and in all, as it arrives: past these the window refuses it before decoding it, since a 1 MB file can decode to 1.6 GB. */
  decodeSide: 16_384,
  decodePixels: 50_000_000,
  pdfPages: 100,
  /** How long a PDF may take to read, and the most memory it may hold while it is read, before reading it is ended. */
  pdfReadingMs: 30_000,
  pdfMemoryBytes: 1.5 * 1024 * megabyte,
  textCharacters: 200_000,
  scanPictures: 5,
} as const;

export const acceptedFilesLine = `hubnx Agent reads pictures (PNG, JPEG, WebP and GIF), PDFs and text files, up to ${attachmentLimits.fileBytes / megabyte} MB each and ${attachmentLimits.filesPerMessage} in one message.`;

export type PictureType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";
const pictureTypeByExtension: Readonly<Record<string, PictureType>> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

/** Files whose bytes are words: documents, data, mail and calendars, and code. */
const textExtensions: ReadonlySet<string> = new Set(
  ("txt text md markdown mdx rst csv tsv json jsonl ndjson yaml yml toml ini cfg conf xml html htm css scss sass less eml ics vcf srt vtt log diff patch tex bib " +
    "js mjs cjs jsx ts tsx py rb go rs java kt kts swift c h cc cpp cxx hpp cs php sh bash zsh fish bat ps1 sql r lua pl pm dart scala clj ex exs erl hs ml vue svelte gradle").split(" "),
);
const textFileNames: ReadonlySet<string> = new Set(["dockerfile", "makefile", "readme", "license", "changelog"]);

const extensionOf = (name: string) => (name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "");

export type Kind = "picture" | "pdf" | "text";

/** What the name and the type the sender gave say it is; the bytes decide later. Null: not a kind that is read. */
export function kindClaimed(file: { readonly name: string; readonly mediaType: string }): Kind | null {
  const extension = extensionOf(file.name);
  const mediaType = file.mediaType.toLowerCase();
  if (Object.hasOwn(pictureTypeByExtension, extension) || (Object.values(pictureTypeByExtension) as string[]).includes(mediaType)) return "picture";
  if (extension === "pdf" || mediaType === "application/pdf") return "pdf";
  // The ending alone decides: a type the sender states ("text/plain" on a ".hta" or ".command") never makes a file text, since
  // a text file is saved and shown as a document under the name it came with.
  if (textExtensions.has(extension) || textFileNames.has(file.name.toLowerCase())) return "text";
  return null;
}

/**
 * Whether pressing a saved file opens it: only a picture or a PDF, by the ending it is saved under, which is what the
 * system opens it by. A text or code file is shown in its folder instead, never opened: opening a `.command`, `.bat`,
 * `.ps1` or `.html` would run it or load it in a browser.
 */
export function opensWhenPressed(savedName: string): boolean {
  return Object.hasOwn(pictureTypeByExtension, extensionOf(savedName)) || extensionOf(savedName) === "pdf";
}

/** Names Windows won't make a file of, with any ending after them ("nul.tar.gz" is "nul"). */
const reservedWindowsName = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[\d\u00b9\u00b2\u00b3])$/i;

/**
 * The name a file is shown and saved under: the last part of what was sent (no folders), no control characters, no
 * invisible formatting characters (a right-to-left override makes "fdp.command" read as "command.pdf"), nothing a system
 * refuses in a file name, no leading dots (a hidden or settings file's name), at most 120 characters with the ending
 * kept, and never empty.
 */
export function fileNameFor(sent: string): string {
  const last = sent.split(/[\\/]/).at(-1) ?? "";
  const plain = last.replace(/\p{Cf}/gu, "").replace(/[\p{Cc}<>:"|?*]/gu, "_").replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");
  if (plain === "") return "file";
  const dot = plain.lastIndexOf(".");
  const ending = dot > 0 && plain.length - dot <= 12 ? plain.slice(dot) : "";
  const stem = ending === "" ? plain : plain.slice(0, dot);
  const room = 120 - ending.length;
  const kept = Array.from(stem).slice(0, room).join("");
  // Windows reads "nul.tar.gz" and "CON .txt" as the device, so the name is tested up to its first dot, trailing spaces off.
  const startsWithDeviceName = reservedWindowsName.test(plain.split(".")[0]!.trimEnd());
  return `${startsWithDeviceName ? "_" : ""}${kept}${ending}`;
}

/** A name for a line the person reads: “report.pdf”. */
export const quoted = (name: string) => `“${fileNameFor(name)}”`;

/** The size and the claimed name and type of a file, known before it is downloaded: Telegram and Discord say them first. */
export type FileClaim = { readonly name: string; readonly mediaType: string; readonly size: number };

/**
 * What differs between chats in the lines a person reads. A picture over 5 MB: Telegram has photos, which it shrinks, so a
 * picture sent as a file can be sent again as a photo; Discord keeps every picture as sent, so the only advice is a
 * smaller one.
 */
export type ReadingOptions = { readonly oversizePicture?: "send_as_photo" | "send_smaller" };

/** Why a file isn't taken, and whether the line should also say what is. */
export type Refusal = { readonly why: string; readonly addsWhatIsAccepted: boolean };

/** One line for any number of refusals: each reason, then what is accepted once. */
export function refusalLine(refusals: readonly Refusal[]): string | null {
  if (refusals.length === 0) return null;
  return [...refusals.map((refusal) => refusal.why), ...(refusals.some((refusal) => refusal.addsWhatIsAccepted) ? [acceptedFilesLine] : [])].join(" ");
}

export function claimRefusal(file: FileClaim, options: ReadingOptions = {}): Refusal | null {
  const kind = kindClaimed(file);
  if (file.mediaType.toLowerCase().startsWith("audio/")) return { why: "hubnx Agent doesn't listen to voice notes or audio yet: please type it.", addsWhatIsAccepted: true };
  if (kind === null) return { why: `${quoted(file.name)} isn't a kind of file hubnx Agent reads.`, addsWhatIsAccepted: true };
  if (file.size > attachmentLimits.fileBytes) return { why: `${quoted(file.name)} is over ${attachmentLimits.fileBytes / megabyte} MB.`, addsWhatIsAccepted: true };
  if (kind === "picture" && file.size > attachmentLimits.pictureBytes) {
    const advice = options.oversizePicture === "send_smaller" ? "Send a smaller one." : "Send it as a photo instead.";
    return { why: `${quoted(file.name)} is over ${attachmentLimits.pictureBytes / megabyte} MB. ${advice}`, addsWhatIsAccepted: false };
  }
  return null;
}

export const tooManyRefusal = (name: string): Refusal => ({ why: `${quoted(name)} is more than the ${attachmentLimits.filesPerMessage} files hubnx Agent takes in one message.`, addsWhatIsAccepted: true });

/** Whether a picture of this size may be decoded at all. */
export const pictureSizeAllowed = (size: { readonly width: number; readonly height: number }): boolean =>
  size.width <= attachmentLimits.decodeSide && size.height <= attachmentLimits.decodeSide && size.width * size.height <= attachmentLimits.decodePixels;

export const pictureTooBigRefusal = (name: string): Refusal => ({
  why: `${quoted(name)} is too big to open: pictures can be at most ${attachmentLimits.decodeSide.toLocaleString("en-US")} pixels on a side and ${attachmentLimits.decodePixels / 1_000_000} megapixels in all.`,
  addsWhatIsAccepted: false,
});

/** Why a PDF's reading was ended before it was done: a limit it passed, or Stop. */
export type PdfGaveUp = "too_slow" | "too_much_memory" | "stopped";

export const pdfGaveUpRefusal = (name: string, why: PdfGaveUp): Refusal => ({
  why: why === "too_slow" ? `${quoted(name)} took too long to read, so hubnx Agent gave up on it.` : why === "too_much_memory" ? `${quoted(name)} needs more memory than hubnx Agent gives one file, so it can't be read.` : `Reading ${quoted(name)} was stopped.`,
  addsWhatIsAccepted: false,
});

/** A file whose bytes aren't what its name or type said (a text file that is binary, a ".png" that isn't a picture). */
export const notWhatItsNameSaysRefusal = (name: string): Refusal => ({ why: `${quoted(name)} isn't what its name says, so hubnx Agent can't read it.`, addsWhatIsAccepted: true });

/**
 * The plain line for a file that can't be taken, from what is known before its bytes are fetched (so a chat channel
 * never downloads 20 MB it must refuse), or null when it may be. A picture over 5 MB that came uncompressed gets "Send
 * it as a photo instead": the core can't shrink it (the window scales its own with Electron; Telegram's photo sizes
 * are picked at or under 2,048 pixels).
 */
export function refusalBeforeReading(file: FileClaim, options: ReadingOptions = {}): string | null {
  const refusal = claimRefusal(file, options);
  return refusal && refusalLine([refusal]);
}

/**
 * Which of the files offered fit in a message that has `room` places left, in order, and one plain line for those that
 * don't: a kind that isn't read, a file over its limit, or a file past the last place. What the window and its file
 * picker say before any bytes are read; the core says the same again to what it is sent (`readAttachments`).
 */
export function admitFiles<Offered extends FileClaim>(offered: readonly Offered[], room: number): { readonly admitted: Offered[]; readonly refusal: string | null } {
  const admitted: Offered[] = [];
  const refusals: Refusal[] = [];
  for (const file of offered) {
    const refusal = claimRefusal(file) ?? (admitted.length >= room ? tooManyRefusal(file.name) : null);
    if (refusal) refusals.push(refusal);
    else admitted.push(file);
  }
  return { admitted, refusal: refusalLine(refusals) };
}
