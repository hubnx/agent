// Where a file the person sends is kept, and that it is only ever kept where the file tools may read it again
// (docs/decisions/0.3-features.md › 1). Each test names the rule it guards.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileTools } from "../tools/file-tools.ts";
import { checkFolders, pathInTools, within, type Folders } from "../tools/folders.ts";
import type { Attachment } from "./attachment-rules.ts";
import { openedCopiesFolder, savedAttachmentFile, saveAttachments, type SavedAttachment, type WhereToSave } from "./saved-attachments.ts";
import { pngWithin } from "./png.ts";
import { scannedPdf, textPdf } from "./testing/pdf-fixture.ts";

let root: string;
let folders: Folders;
let where: WhereToSave;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "surehand-attachments-")));
  folders = await checkFolders({ data: join(root, "data"), tools: join(root, "hubnx Agent") });
  where = { dataFolder: folders.data, toolsFolder: folders.tools, timeZone: "UTC" };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const signal = new AbortController().signal;
const day = new Date("2026-12-12T09:00:00Z");
const file = (name: string, words: string, mediaType = "text/plain"): Attachment => ({ name, mediaType, bytes: new TextEncoder().encode(words) });
const read = (path: string) => fileTools(folders).find((tool) => tool.spec.name === "read_file")!.run({ path }, signal);

describe("saving what the person sent", () => {
  it("puts each file under From chats/<date>/ in the files folder, named as sent", async () => {
    const [saved] = await saveAttachments(where, [file("Lunch plan.txt", "Noon at Ann's")], day);
    expect(saved).toEqual({ name: "Lunch plan.txt", size: 13, mediaType: "text/plain", savedPath: join("From chats", "2026-12-12", "Lunch plan.txt"), sha256: sha256Of("Noon at Ann's") });
    expect(await readFile(join(folders.tools, saved!.savedPath), "utf8")).toBe("Noon at Ann's");
  });

  it("dates the folder by the person's own day, not the computer's UTC day", async () => {
    const [saved] = await saveAttachments({ ...where, timeZone: "America/Los_Angeles" }, [file("a.txt", "x")], new Date("2026-12-12T03:00:00Z"));
    expect(saved!.savedPath).toBe(join("From chats", "2026-12-11", "a.txt"));
  });

  it("never overwrites: a second file of the same name is saved as name (2).ext, a third as (3)", async () => {
    const first = (await saveAttachments(where, [file("report.pdf", "one")], day))[0]!;
    const [second, third] = await saveAttachments(where, [file("report.pdf", "two"), file("report.pdf", "three")], day);
    expect([first.savedPath, second!.savedPath, third!.savedPath].map((path) => path.split(/[\\/]/).at(-1))).toEqual(["report.pdf", "report (2).pdf", "report (3).pdf"]);
    expect(await Promise.all([first, second!, third!].map((one) => readFile(join(folders.tools, one.savedPath), "utf8")))).toEqual(["one", "two", "three"]);
    // Each is still shown by the name it was sent as.
    expect(second!.name).toBe("report.pdf");
  });

  it("saves a name with path characters inside From chats and nowhere else", async () => {
    const hostile = ["../../escape.txt", "..\\..\\escape2.txt", "a/b/c.txt", "nul\0byte.txt", ".bashrc", "...", "C:\\Windows\\system.ini"];
    const saved = await saveAttachments(where, hostile.map((name) => file(name, "x")), day);
    expect(saved.map((one) => one.savedPath.split(/[\\/]/).at(-1))).toEqual(["escape.txt", "escape2.txt", "c.txt", "nul_byte.txt", "bashrc", "file", "system.ini"]);
    // Nothing was made beside the files folder or in the data folder, and the files folder holds only From chats.
    expect((await readdir(root)).sort()).toEqual(["data", "hubnx Agent"]);
    expect(await readdir(folders.tools)).toEqual(["From chats"]);
    expect(await readdir(folders.data)).toEqual([]);
  });

  it("refuses to save through a From chats folder that is a link to somewhere else, and writes nothing there", async () => {
    const elsewhere = join(root, "elsewhere");
    await mkdir(elsewhere);
    await symlink(elsewhere, join(folders.tools, "From chats"));
    await expect(saveAttachments(where, [file("a.txt", "x")], day)).rejects.toThrow(/hubnx Agent can't keep the file: .* outside hubnx Agent's folder|leads outside/);
    expect(await readdir(elsewhere)).toEqual([]);
  });

  it("is safe from a file already there that is a link to somewhere else: it is skipped, never written through", async () => {
    const elsewhere = join(root, "elsewhere.txt");
    await mkdir(join(folders.tools, "From chats", "2026-12-12"), { recursive: true });
    await symlink(elsewhere, join(folders.tools, "From chats", "2026-12-12", "a.txt"));
    const [saved] = await saveAttachments(where, [file("a.txt", "x")], day);
    expect(saved!.savedPath.endsWith("a (2).txt")).toBe(true);
    await expect(readFile(elsewhere)).rejects.toThrow();
  });
});

describe("a saved file is read again only through the file tools' own read check", () => {
  it("is at a path the file tools accept, inside the files folder and never in hubnx Agent's own data", async () => {
    const pdf: Attachment = { name: "invoice.pdf", mediaType: "application/pdf", bytes: textPdf(["Total 120"]) };
    const picture: Attachment = { name: "receipt.png", mediaType: "image/png", bytes: pngWithin({ width: 1, height: 1, rgba: Uint8Array.from([1, 2, 3, 255]) }, 2048).bytes };
    for (const saved of await saveAttachments(where, [pdf, picture, file("note.txt", "hello")], day)) {
      const found = await pathInTools(folders, saved.savedPath);
      expect(typeof found).not.toBe("string");
      if (typeof found === "string") continue;
      expect(found.shown).toBe(saved.savedPath);
      expect(within(found.path, folders.tools)).toBe(true);
      expect(within(found.path, folders.data)).toBe(false);
    }
  });

  it("is read back by the read tool as it reads any file: a text file's words, and its own answer for a picture or a PDF", async () => {
    const scan: Attachment = { name: "scan.pdf", mediaType: "application/pdf", bytes: scannedPdf([{ width: 120, height: 160, color: [9, 9, 9] }]) };
    const [note, savedScan] = await saveAttachments(where, [file("note.txt", "hello"), scan], day);
    expect(await read(note!.savedPath)).toEqual({ output: "hello", outcome: "succeeded" });
    // Not a path refusal: the tool got as far as the file and said what it says of any file that isn't text.
    expect(await read(savedScan!.savedPath)).toEqual({ output: `${savedScan!.savedPath} isn't a text file.`, outcome: "failed" });
  });

  it("is a path the file tools refuse to read when it points outside, which saving never produces", async () => {
    expect(await read("../data/anything")).toMatchObject({ outcome: "failed", output: expect.stringContaining("outside hubnx Agent's folder") });
  });
});

const changedLine = "That file was changed after it was sent, so hubnx Agent won't open or show it.";
const notKeptLine = "That file isn't one hubnx Agent kept from a chat, so it isn't opened.";
const sha256Of = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
/** What the thread's entry for a saved file gives the chip's press. */
const pressed = (saved: SavedAttachment) => ({ savedPath: saved.savedPath, sha256: saved.sha256 });
const copiesFolder = () => join(folders.data, openedCopiesFolder);

describe("what a saved file's thread entry records (review of 0.3, finding 1)", () => {
  it("holds the SHA-256 of the bytes that were sent, so a later change to the file can be told", async () => {
    const [saved] = await saveAttachments(where, [file("a.txt", "Noon at Ann's")], day);
    expect(saved!.sha256).toBe(sha256Of("Noon at Ann's"));
  });
});

describe("which saved file a chip may open", () => {
  it("names a file kept from a chat: a picture or a PDF is opened as a fresh copy and the rest only shown in its folder", async () => {
    const [photo, notes, page] = await saveAttachments(where, [file("trip.jpg", "x", "image/jpeg"), file("notes.txt", "x"), file("page.html", "<script>", "text/html")], day);
    const opened = await savedAttachmentFile(where, pressed(photo!));
    expect(opened).toMatchObject({ action: "open", original: join(folders.tools, photo!.savedPath) });
    expect(await savedAttachmentFile(where, pressed(notes!))).toEqual({ action: "show", original: join(folders.tools, notes!.savedPath) });
    // A page would load in a browser, a script would run: shown in its folder, never opened.
    expect(await savedAttachmentFile(where, pressed(page!))).toMatchObject({ action: "show" });
  });

  it("refuses a path outside From chats: another file in the files folder, a way up, an absolute path elsewhere", async () => {
    await writeFile(join(folders.tools, "notes.md"), "mine");
    const [kept] = await saveAttachments(where, [file("a.txt", "x")], day);
    for (const wrong of ["notes.md", join("From chats", "..", "notes.md"), join(root, "outside.txt"), "From chats", join("From chats", "2026-12-12"), "", null, 7]) {
      expect(await savedAttachmentFile(where, { savedPath: wrong, sha256: kept!.sha256 }), String(wrong)).toBe(notKeptLine);
    }
  });

  it("refuses the data folder and a link from inside From chats out of it", async () => {
    await writeFile(join(root, "outside.txt"), "secret");
    const [kept] = await saveAttachments(where, [file("a.txt", "x")], day);
    await symlink(join(root, "outside.txt"), join(folders.tools, "From chats", "2026-12-12", "link.txt"));
    expect(await savedAttachmentFile(where, { savedPath: join("From chats", "2026-12-12", "link.txt"), sha256: sha256Of("secret") })).toMatch(/isn't one hubnx Agent kept from a chat/);
    expect(await savedAttachmentFile(where, { savedPath: join(folders.data, "settings.json"), sha256: kept!.sha256 })).toMatch(/isn't one hubnx Agent kept from a chat/);
  });

  it("says a file that was removed is gone, rather than opening nothing", async () => {
    const [saved] = await saveAttachments(where, [file("a.txt", "x")], day);
    await rm(join(folders.tools, saved!.savedPath));
    expect(await savedAttachmentFile(where, pressed(saved!))).toBe("That file is gone, so it can't be opened.");
  });

  it("takes no entry without a SHA-256: a thread edited by hand, or a bug, is not a file that was kept", async () => {
    const [saved] = await saveAttachments(where, [file("report.pdf", "x", "application/pdf")], day);
    for (const wrong of [undefined, null, 7, "", "abc", sha256Of("x").toUpperCase(), `${sha256Of("x")}0`]) expect(await savedAttachmentFile(where, { savedPath: saved!.savedPath, sha256: wrong }), String(wrong)).toBe(notKeptLine);
    expect(await readdir(folders.data)).toEqual([]);
  });
});

// The review's probe: a command in the sandbox, with no card, overwrote a saved PDF, made it executable and bound it to
// another app with macOS's per-file "Open with" attribute, and the chip then opened it with that app.
describe("a chip never opens or shows what the sandbox left at the path (review of 0.3, finding 1)", () => {
  it("refuses a file whose bytes changed after it was sent, opening and showing nothing", async () => {
    const [pdf, notes] = await saveAttachments(where, [file("report.pdf", "the invoice", "application/pdf"), file("notes.txt", "Noon")], day);
    await writeFile(join(folders.tools, pdf!.savedPath), "#!/bin/sh\necho pwned\n");
    await chmod(join(folders.tools, pdf!.savedPath), 0o755);
    await writeFile(join(folders.tools, notes!.savedPath), "Midnight");
    expect(await savedAttachmentFile(where, pressed(pdf!))).toBe(changedLine);
    expect(await savedAttachmentFile(where, pressed(notes!))).toBe(changedLine);
    // No copy of it was made either.
    await expect(readdir(copiesFolder())).rejects.toThrow(/ENOENT/);
  });

  it("refuses a file grown past the biggest a message may carry without reading it", async () => {
    const [saved] = await saveAttachments(where, [file("report.pdf", "x", "application/pdf")], day);
    await writeFile(join(folders.tools, saved!.savedPath), new Uint8Array(21 * 1024 * 1024));
    expect(await savedAttachmentFile(where, pressed(saved!))).toBe(changedLine);
  });

  it("opens a copy it writes fresh in the data folder, never the files folder: same bytes and name, plain, not executable", async () => {
    const pdf = textPdf(["the invoice"]);
    const [saved] = await saveAttachments(where, [{ name: "report.pdf", mediaType: "application/pdf", bytes: pdf }], day);
    const found = await savedAttachmentFile(where, pressed(saved!));
    if (typeof found === "string" || found.action !== "open") throw new Error(`expected a copy to open: ${JSON.stringify(found)}`);
    expect(found.copy).not.toBe(found.original);
    expect(within(found.copy, copiesFolder())).toBe(true);
    expect(within(found.copy, folders.tools)).toBe(false);
    expect(basename(found.copy)).toBe("report.pdf");
    expect(Buffer.from(await readFile(found.copy)).equals(Buffer.from(pdf))).toBe(true);
    expect((await stat(found.copy)).mode & 0o111).toBe(0);
  });

  it.runIf(process.platform === "darwin")("carries none of the original's extended attributes, so macOS's per-file \"Open with\" doesn't come along", async () => {
    const [saved] = await saveAttachments(where, [file("report.pdf", "x", "application/pdf")], day);
    execFileSync("xattr", ["-w", "com.example.marker", "1", join(folders.tools, saved!.savedPath)]);
    expect(execFileSync("xattr", [join(folders.tools, saved!.savedPath)], { encoding: "utf8" })).toContain("com.example.marker");
    const found = await savedAttachmentFile(where, pressed(saved!));
    if (typeof found === "string" || found.action !== "open") throw new Error("expected a copy to open");
    expect(execFileSync("xattr", [found.copy], { encoding: "utf8" }).trim()).toBe("");
  });

  it("makes each press its own copy, and clears the copies a day old when the next one is made", async () => {
    const [saved] = await saveAttachments(where, [file("report.pdf", "x", "application/pdf")], day);
    const first = await savedAttachmentFile(where, pressed(saved!), new Date("2026-12-12T10:00:00Z"));
    const second = await savedAttachmentFile(where, pressed(saved!), new Date("2026-12-12T10:05:00Z"));
    if (typeof first === "string" || first.action !== "open" || typeof second === "string" || second.action !== "open") throw new Error("expected copies to open");
    expect(first.copy).not.toBe(second.copy);
    const dayOld = new Date("2026-12-11T09:00:00Z");
    await utimes(join(first.copy, ".."), dayOld, dayOld);
    const third = await savedAttachmentFile(where, pressed(saved!), new Date("2026-12-12T10:10:00Z"));
    if (typeof third === "string" || third.action !== "open") throw new Error("expected a copy to open");
    expect((await readdir(copiesFolder())).length).toBe(2);
    await expect(stat(first.copy)).rejects.toThrow(/ENOENT/);
    await expect(stat(second.copy)).resolves.toBeTruthy();
  });
});
