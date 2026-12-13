// Pictures and files in the window (docs/decisions/0.3-features.md › 1): the paperclip beside the message box, and a file
// pasted or dropped into it, each shown as a chip above the box (its picture or glyph, name, size and × to remove), sent
// with the message; and the chips a sent message keeps in the conversation, which open the saved picture or PDF and show
// any other kind in its folder. What is accepted, and the plain line for what isn't, are the core's
// (attachment-rules.ts), said here before any byte is read; the main process scales a picture and says the rest.
import type { SavedAttachment } from "@surehand/core/channels";
import { admitFiles, attachmentLimits, notWhatItsNameSaysRefusal, opensWhenPressed, refusalLine } from "@surehand/core/channels/attachment-rules";
import type { AttachedFile, AttachmentsAdded, SurehandBridge } from "../shared/protocol.ts";
import { words } from "../shared/words.ts";
import { button, element } from "./dom.ts";

const said = words.attachments;

/** A file's picture, or a glyph for the kind it is when it has none (the CSS draws both). */
function chipIcon(thumbnail: string | null, kind: "picture" | "file"): HTMLElement {
  return thumbnail ? element("img", { className: "chip-thumb", src: thumbnail, alt: "" }) : element("span", { className: `chip-glyph ${kind}`, attributes: { "aria-hidden": "true" } });
}

function chipText(name: string, size: number): HTMLElement {
  return element("span", { className: "chip-text" }, element("span", { className: "chip-name", textContent: name, title: name }), element("span", { className: "chip-size", textContent: said.size(size) }));
}

/** The conversation's chips for a message's saved files: each a button that opens the file (a picture, a PDF) or shows it in its folder. */
export function savedChips(attachments: readonly SavedAttachment[], open: (file: SavedAttachment) => void): HTMLElement {
  return element(
    "ul",
    { className: "message-files", attributes: { "aria-label": said.attachedLabel } },
    ...attachments.map((file) => {
      const opens = opensWhenPressed(file.savedPath);
      const label = (opens ? said.opens : said.shows)(file.name, said.size(file.size));
      const chip = element("button", { type: "button", className: "chip", title: label, attributes: { "aria-label": label }, onclick: () => open(file) }, chipIcon(null, file.mediaType.startsWith("image/") ? "picture" : "file"), chipText(file.name, file.size));
      return element("li", {}, chip);
    }),
  );
}

export type AttachmentTray = {
  /** The files to send with the message, in the order they were added. */
  files(): readonly AttachedFile[];
  /** Empties the tray once a message has taken its files. */
  clear(): void;
  /** Puts back files a message that couldn't be sent had taken. */
  restore(files: readonly AttachedFile[]): void;
};

export type AttachmentTrayParts = {
  readonly surehand: SurehandBridge;
  /** Where the chips go, above the box. */
  readonly list: HTMLUListElement;
  readonly attach: HTMLButtonElement;
  readonly box: HTMLTextAreaElement;
  /** What a file dropped on it is attached; it shows it is a target while one is dragged over the window. */
  readonly dropTarget: HTMLElement;
  /** False while there is no message box to send from (no AI chosen yet, hubnx Agent not running). */
  readonly allowed: () => boolean;
  /** The line for files that weren't taken, or null once there is none to say. */
  readonly say: (line: string | null) => void;
};

/** Pictures the main process can't read (Electron reads PNG and JPEG only) are read here, where the page's own decoder reads GIF and WebP, and handed on as PNG. */
const pageDecodes = (file: File) => /^image\/(gif|webp)$/.test(file.type) || /\.(gif|webp)$/i.test(file.name);

async function bytesOf(file: File): Promise<{ readonly name: string; readonly mediaType: string; readonly bytes: Uint8Array }> {
  if (!pageDecodes(file)) return { name: file.name, mediaType: file.type, bytes: new Uint8Array(await file.arrayBuffer()) };
  const picture = await createImageBitmap(file);
  const canvas = new OffscreenCanvas(picture.width, picture.height);
  canvas.getContext("2d")?.drawImage(picture, 0, 0);
  picture.close();
  const png = await canvas.convertToBlob({ type: "image/png" });
  return { name: file.name, mediaType: "image/png", bytes: new Uint8Array(await png.arrayBuffer()) };
}

export function attachmentTray(parts: AttachmentTrayParts): AttachmentTray {
  const { surehand, list, attach, box, dropTarget } = parts;
  let files: AttachedFile[] = [];
  const room = () => attachmentLimits.filesPerMessage - files.length;

  attach.setAttribute("aria-label", said.attach);
  attach.title = said.attach;
  list.setAttribute("aria-label", said.attachedLabel);
  list.setAttribute("aria-live", "polite");
  list.setAttribute("aria-relevant", "additions");

  /** One chip with its ×: the file goes from the tray and the keyboard goes back to the box. */
  function chipFor(file: AttachedFile): HTMLLIElement {
    const remove = button("×", () => {
      files = files.filter((each) => each !== file);
      chip.remove();
      showOnlyWhenFilled();
      box.focus();
    }, "chip-remove");
    remove.setAttribute("aria-label", said.remove(file.name));
    remove.title = said.remove(file.name);
    const chip = element("li", { className: "chip" }, chipIcon(file.thumbnail, file.mediaType.startsWith("image/") ? "picture" : "file"), chipText(file.name, file.bytes.length), remove);
    return chip;
  }

  const showOnlyWhenFilled = () => void (list.hidden = files.length === 0);

  /** Chips are added to the list, never drawn again whole, so a screen reader announces only what was added. */
  function append(more: readonly AttachedFile[]): void {
    files = [...files, ...more];
    list.append(...more.map(chipFor));
    showOnlyWhenFilled();
  }

  function added(result: AttachmentsAdded): void {
    append(result.files);
    parts.say(result.refusal);
  }

  const failed = (error: unknown) => parts.say(said.notAttached(error instanceof Error ? error.message : String(error)));

  /** Files pasted or dropped: what fits is read, scaled by the main process, and shown as chips; the rest is said, in the core's words. */
  async function offer(candidates: readonly File[]): Promise<void> {
    const { admitted, refusal } = admitFiles(candidates.map((file) => ({ file, name: file.name, mediaType: file.type, size: file.size })), room());
    if (admitted.length === 0) return parts.say(refusal);
    const read: Awaited<ReturnType<typeof bytesOf>>[] = [];
    const unreadable: string[] = [];
    for (const { file } of admitted) {
      try {
        read.push(await bytesOf(file));
      } catch {
        // A picture the page itself can't decode: said as a file that isn't what its name says.
        unreadable.push(file.name);
      }
    }
    const prepared: AttachmentsAdded = read.length > 0 ? await surehand.app({ method: "prepare_attachments", files: read }) : { files: [], refusal: null };
    const notRead = refusalLine(unreadable.map(notWhatItsNameSaysRefusal));
    added({ files: prepared.files, refusal: [refusal, notRead, prepared.refusal].filter((line) => line !== null).join(" ") || null });
  }

  attach.addEventListener("click", () => {
    if (parts.allowed()) void surehand.app({ method: "choose_attachments", room: room() }).then(added, failed);
  });

  box.addEventListener("paste", (event) => {
    const pasted = [...(event.clipboardData?.files ?? [])];
    // Only a file changes what pasting does: pasted words go into the box as always.
    if (pasted.length === 0 || !parts.allowed()) return;
    event.preventDefault();
    void offer(pasted).catch(failed);
  });

  // A file dropped anywhere in the window is attached, never opened by the page itself (which would leave the conversation).
  const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") === true;
  // The box's own placeholder (it names the assistant, which can change), put back when the file leaves.
  let placeholderBefore: string | null = null;
  const hover = (on: boolean) => {
    dropTarget.classList.toggle("dropping", on);
    if (on && placeholderBefore === null) {
      placeholderBefore = box.placeholder;
      box.placeholder = said.dropHere;
    } else if (!on && placeholderBefore !== null) {
      box.placeholder = placeholderBefore;
      placeholderBefore = null;
    }
  };
  for (const kind of ["dragenter", "dragover"] as const) {
    document.addEventListener(kind, (event) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = parts.allowed() ? "copy" : "none";
      hover(parts.allowed());
    });
  }
  // Leaving the window (no element is entered) ends the highlight; moving between its parts does not.
  document.addEventListener("dragleave", (event) => {
    if (carriesFiles(event) && event.relatedTarget === null) hover(false);
  });
  document.addEventListener("drop", (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    hover(false);
    const dropped = [...(event.dataTransfer?.files ?? [])];
    if (dropped.length > 0 && parts.allowed()) void offer(dropped).catch(failed);
  });

  showOnlyWhenFilled();
  return {
    files: () => files,
    clear() {
      files = [];
      list.replaceChildren();
      showOnlyWhenFilled();
      parts.say(null);
    },
    restore(back) {
      // Before any added meanwhile, in the order they were first added.
      const meanwhile = files;
      files = [];
      list.replaceChildren();
      append([...back, ...meanwhile]);
    },
  };
}
