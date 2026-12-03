// The person's own picture for their assistant (docs/decisions/v1-step3.md › 3b): picked in the system's dialog, made
// square (its middle) and 256 px, kept as `assistant/picture.png` in the data folder and never read from where it was
// picked again. The window gets it as a data URL. It never leaves the computer, except where the person saves a copy
// for BotFather (Telegram lets only BotFather set a bot's picture). A check run gives a file instead of the dialogs,
// which would take the screen (check-run.ts).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { dialog, nativeImage, type BrowserWindow } from "electron";

const side = 256;

export function assistantPicture(dataFolder: string) {
  const file = path.join(dataFolder, "assistant", "picture.png");
  return {
    /** False when the person closed the dialog without one; throws, in plain words, for a file that isn't a picture. */
    async choose(window: BrowserWindow | null, given: string | null): Promise<boolean> {
      // The system's own reader (QuickLook on a Mac, the shell on Windows) takes an iPhone's HEIC, GIF and WebP, and
      // turns a photo the right way up; elsewhere Electron reads PNG and JPEG only (step 3's review, app 4 and 23).
      const systemReads = process.platform === "darwin" || process.platform === "win32";
      const extensions = systemReads ? ["png", "jpg", "jpeg", "heic", "gif", "webp"] : ["png", "jpg", "jpeg"];
      const options = { title: "Choose a picture", properties: ["openFile"] as "openFile"[], filters: [{ name: "Pictures", extensions }] };
      const picked = given ? given : (window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)).filePaths[0];
      if (!picked) return false;
      const image = systemReads ? await nativeImage.createThumbnailFromPath(picked, { width: 1024, height: 1024 }).catch(() => nativeImage.createEmpty()) : nativeImage.createFromPath(picked);
      if (image.isEmpty()) throw new Error(`That file isn't a picture hubnx Agent can read: choose a photo (${systemReads ? "PNG, JPEG, HEIC, GIF or WebP" : "PNG or JPEG"}).`);
      const { width, height } = image.getSize();
      const edge = Math.min(width, height);
      const square = image.crop({ x: Math.floor((width - edge) / 2), y: Math.floor((height - edge) / 2), width: edge, height: edge }).resize({ width: side, height: side, quality: "best" });
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, square.toPNG(), { mode: 0o600 });
      return true;
    },
    /** The kept picture as a data URL; null when there's none. */
    async dataUrl(): Promise<string | null> {
      try {
        return `data:image/png;base64,${(await readFile(file)).toString("base64")}`;
      } catch {
        return null;
      }
    },
    /** A PNG the window drew (the chosen picture), saved where the person picks: for BotFather's /setuserpic. */
    async save(window: BrowserWindow | null, png: unknown, name: unknown, givenFolder: string | null): Promise<void> {
      // What the window sends is data: only a PNG that really is one (read back and written again), a plain file name.
      const image = typeof png === "string" && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(png) ? nativeImage.createFromDataURL(png) : nativeImage.createEmpty();
      if (image.isEmpty()) throw new Error("That isn't a picture hubnx Agent can save.");
      const fileName = `${(typeof name === "string" ? name : "Assistant").replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "Assistant"}.png`;
      const options = { title: "Save the picture for BotFather", defaultPath: fileName };
      const target = givenFolder ? path.join(givenFolder, fileName) : (window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)).filePath;
      if (!target) return;
      await writeFile(target, image.toPNG());
    },
  };
}
