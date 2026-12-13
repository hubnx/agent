// Files for a message, on the main process's side (docs/decisions/0.3-features.md › 1): the system's file picker, a
// picture scaled and re-encoded with Electron's `nativeImage` before its bytes go to the core, and a saved file's chip
// pressed in the thread. What is accepted, and the plain lines for what isn't, are the core's (attachment-rules.ts);
// the window and this process both say them, never write them again.
import { appendFile, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { dialog, nativeImage, shell, type BrowserWindow } from "electron";
import { admitFiles, attachmentLimits, claimRefusal, kindClaimed, notWhatItsNameSaysRefusal, pictureSizeAllowed, pictureTooBigRefusal, refusalLine, type Attachment, type Refusal } from "@surehand/core/channels/attachment-rules";
import { savedAttachmentFile } from "@surehand/core/channels/saved-attachments";
import { readSettings } from "@surehand/core/running";
import type { AttachedFile, AttachmentsAdded } from "../src/shared/protocol.ts";
import { declaredSize, hasTransparency, nameFor, scaledSize, type EncodedAs } from "./picture-scale.ts";

/** JPEG's quality for a photo: sharp enough to read small print in a screenshot, a fraction of a PNG's size. */
const jpegQuality = 90;
/** A chip's picture is drawn 32 px square; twice that for a sharp screen. */
const thumbnailSide = 64;

/** What a check run gives instead of the system's dialogs, which would take the screen (check-run.ts). */
export type CheckAttachments = { readonly files: readonly string[] | null; readonly openedRecord: string | null };

const bufferOf = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
/** Exactly these bytes in a buffer of their own: what is sent over a port takes the whole buffer a view sits in, not only the view. */
const bytesOf = (bytes: Uint8Array) => new Uint8Array(bytes);

export function attachmentFiles(options: { readonly dataFolder: string; readonly check: CheckAttachments | null }) {
  /** One picture, scaled to at most the limit's side and re-encoded; null when Electron can't read it (it reads PNG and JPEG only). */
  function preparedPicture(file: Attachment): AttachedFile | null {
    const image = nativeImage.createFromBuffer(bufferOf(file.bytes));
    if (image.isEmpty()) return null;
    const size = image.getSize();
    const target = scaledSize(size.width, size.height, attachmentLimits.pictureSide);
    const scaled = target.width === size.width && target.height === size.height ? image : image.resize({ ...target, quality: "best" });
    let encodedAs: EncodedAs = hasTransparency(scaled.toBitmap()) ? "image/png" : "image/jpeg";
    let encoded = encodedAs === "image/png" ? scaled.toPNG() : scaled.toJPEG(jpegQuality);
    // A see-through picture too big to send loses its see-through parts rather than the picture.
    if (encodedAs === "image/png" && encoded.length > attachmentLimits.pictureBytes) {
      encodedAs = "image/jpeg";
      encoded = scaled.toJPEG(jpegQuality);
    }
    const small = scaledSize(target.width, target.height, thumbnailSide);
    return { name: nameFor(file.name, encodedAs), mediaType: encodedAs, bytes: bytesOf(encoded), thumbnail: scaled.resize({ ...small, quality: "good" }).toDataURL() };
  }

  /** Each file ready to send: a picture scaled, anything else as it is; one line for each that isn't taken. */
  function prepare(files: readonly Attachment[]): AttachmentsAdded {
    const ready: AttachedFile[] = [];
    const refusals: Refusal[] = [];
    for (const file of files) {
      const claimsPicture = kindClaimed(file) === "picture";
      // The header is read first: a small file can declare a picture of gigabytes, and decoding it takes them from this one
      // process, which has no sandbox. One whose size can't be read is not decoded either.
      const size = claimsPicture ? declaredSize(file.bytes) : null;
      if (size !== null && !pictureSizeAllowed(size)) {
        refusals.push(pictureTooBigRefusal(file.name));
        continue;
      }
      // What a picture's name or type claims is read as one: a file that isn't what it says is refused here, not sent on.
      const after = claimsPicture ? (size === null ? null : preparedPicture(file)) : { ...file, thumbnail: null };
      if (after === null) {
        refusals.push(notWhatItsNameSaysRefusal(file.name));
        continue;
      }
      // Asked again of what is sent, since the page's own check is a courtesy: a see-through picture can still be over the limit.
      const refusal = claimRefusal({ name: after.name, mediaType: after.mediaType, size: after.bytes.length });
      if (refusal) refusals.push(refusal);
      else ready.push(after);
    }
    return { files: ready, refusal: refusalLine(refusals) };
  }

  return {
    prepare: async (files: readonly Attachment[]): Promise<AttachmentsAdded> => prepare(files),

    /** The paperclip: the files the person picks, up to `room`, or those a check run gives. */
    async choose(window: BrowserWindow | null, room: number): Promise<AttachmentsAdded> {
      // A check never opens a dialog: with no files given there is nothing to pick.
      const picked = options.check ? options.check.files : await pickInDialog(window);
      if (!picked || picked.length === 0) return { files: [], refusal: null };
      const claims = await Promise.all(picked.map(async (file) => ({ path: file, name: path.basename(file), mediaType: "", size: (await stat(file)).size })));
      const { admitted, refusal } = admitFiles(claims, Math.max(0, Math.min(room, attachmentLimits.filesPerMessage)));
      const read = await Promise.all(admitted.map(async (claim): Promise<Attachment> => ({ name: claim.name, mediaType: claim.mediaType, bytes: bytesOf(await readFile(claim.path)) })));
      const prepared = prepare(read);
      return { files: prepared.files, refusal: [refusal, prepared.refusal].filter((line) => line !== null).join(" ") || null };
    },

    /**
     * A thread chip pressed. Only a file the core kept from a chat, with the bytes it was sent with, is ever opened or shown
     * (savedAttachmentFile checks the path against the files folder and the bytes against the thread's SHA-256), since the
     * entry comes from the page. A picture or a PDF opens as a fresh copy the core wrote; any other kind is shown in its
     * folder, never opened (a .command, .bat, .ps1 or .html would run). A check run records what it would do instead.
     */
    async open(saved: { readonly savedPath: unknown; readonly sha256: unknown }): Promise<void> {
      const toolsFolder = (await readSettings(options.dataFolder))?.toolsFolder;
      const found = toolsFolder ? await savedAttachmentFile({ toolsFolder, dataFolder: options.dataFolder }, saved) : "hubnx Agent has no files folder yet.";
      if (typeof found === "string") {
        console.error(`surehand_attachment_open_refused: ${found} (asked for ${JSON.stringify(String(saved.savedPath).slice(0, 300))})`);
        throw new Error(found);
      }
      if (options.check) {
        if (options.check.openedRecord) await appendFile(options.check.openedRecord, `${JSON.stringify({ action: found.action, path: found.action === "open" ? found.copy : found.original })}\n`, { mode: 0o600 });
        return;
      }
      if (found.action === "show") return shell.showItemInFolder(found.original);
      const problem = await shell.openPath(found.copy);
      if (problem) {
        // No app here opens it: shown in its folder instead, with the reason.
        shell.showItemInFolder(found.original);
        throw new Error(`No app here opens “${path.basename(found.original)}” (${problem}), so it's shown in its folder.`);
      }
    },
  };
}

async function pickInDialog(window: BrowserWindow | null): Promise<string[]> {
  const options = { title: "Choose files to send", properties: ["openFile", "multiSelections"] as ("openFile" | "multiSelections")[] };
  return (window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)).filePaths;
}
