/**
 * Part 1c's proof (docs/decisions/0.3-features.md › 1, "The window"): pictures and files in the window, on the scripted
 * model (stand-in-model.ts, port 1234), which answers with the parts it received:
 * - The paperclip (reached by keyboard; the files are given to the run instead of the system's dialog), a paste and a drop
 *   each make a chip (name, size, a picture's thumbnail, × to remove); a GIF and a WebP are read by the page and scaled
 *   like the rest; words pasted still paste.
 * - A sixth file, a file over 20 MB and a kind that isn't read are refused in the core's own words, and so is a picture whose
 *   header declares more than 16,384 px a side or 50 megapixels, before anything decodes it.
 * - Sent, the message carries every file; the model got a 3,000 px photo at 2,048 px as a JPEG, a see-through picture as a
 *   PNG, a PDF's words and a text file's, and each is kept under From chats/<day>/.
 * - The conversation's chips: a picture or a PDF opens as a fresh copy of the bytes that were sent (written in the data
 *   folder, never the files folder), any other kind (text, a script, a page) is only shown in its folder, a file changed
 *   since it was sent is neither opened nor shown, and a path outside From chats, or a link out of it, is refused and logged.
 * - Files alone are a message; an AI that can't see pictures is said so and nothing is lost.
 * The chips and the conversation at every size, light and dark. Hidden, never taking the screen (app-run.ts); a run never
 * opens a program or a dialog: what a chip would do is recorded in a file instead. Result in surehand/local/attachments-check/
 * (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-attachments.ts
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { acceptedFilesLine, admitFiles, pictureTooBigRefusal } from "@surehand/core/channels/attachment-rules";
import { textPdf } from "@surehand/core/testing/pdf";
import type { Page } from "playwright-core";
import { pngHeader } from "../electron/testing/picture-headers.ts";
import { dataFolder, launchApp, leftRunning, local, shootEverySize } from "./app-run.ts";
import { appFolder } from "./start.ts";
import { standInModel } from "./stand-in-model.ts";

const out = path.join(local, "attachments-check");
const inputs = path.join(out, "inputs");
const toolsFolder = path.join(local, "app-tools");
await rm(out, { recursive: true, force: true });
await mkdir(inputs, { recursive: true });
const lines: string[] = [];
let failed = false;
const note = (line: string) => {
  console.log(line);
  lines.push(line);
};
const check = (passed: boolean, what: string) => {
  note(`${passed ? "PASS" : "FAIL"}: ${what}`);
  if (!passed) failed = true;
};

// The files the paperclip is given: a 3,000 by 2,000 photo (macOS's own sips makes it from the app's icon) and a text file.
const photo = path.join(inputs, "photo.jpg");
execFileSync("sips", ["-z", "2000", "3000", "-s", "format", "jpeg", path.join(appFolder, "brand", "icon-512.png"), "--out", photo], { stdio: "ignore" });
const notes = path.join(inputs, "notes.txt");
await writeFile(notes, "Dentist on Thursday at 3.\nBuy milk and a birthday card for Jo.\n");
// A GIF, as the page decodes it.
const gif = path.join(inputs, "animation.gif");
execFileSync("sips", ["-s", "format", "gif", path.join(appFolder, "brand", "icon-512.png"), "--out", gif], { stdio: "ignore" });
const invoice = Buffer.from(textPdf(["Invoice 1042 from Billing. Amount due: 120 dollars, by 15 December. Thank you for your business."]));

/** The seeded earlier conversation: files kept in From chats, and entries that name files that must never open. */
const yesterday = new Date(Date.now() - 24 * 3_600_000);
const keptFolder = path.join("From chats", "2026-12-01");
const outside = path.join(out, "outside.txt");
const keptContent = (name: string) => (name.endsWith(".html") ? "<script>alert(1)</script>" : "x");
const sha256Of = (words: string) => createHash("sha256").update(words).digest("hex");
async function seed(data: string): Promise<void> {
  const kept = path.join(toolsFolder, keptFolder);
  await mkdir(kept, { recursive: true });
  for (const name of ["trip.jpg", "lease.pdf", "old setup.command", "page.html"]) await writeFile(path.join(kept, name), keptContent(name));
  // Changed after it was sent: the thread recorded the SHA-256 of the bytes that came, and the sandbox has since written others.
  await writeFile(path.join(kept, "changed.pdf"), "#!/bin/sh\necho changed\n");
  await writeFile(path.join(toolsFolder, "stray.txt"), "a file of the person's, not kept from a chat");
  await writeFile(outside, "outside the files folder");
  await symlink(outside, path.join(kept, "shortcut.txt"));
  const file = (name: string, mediaType: string, size: number, savedPath = path.join(keptFolder, name), sha256 = sha256Of(keptContent(name))) => ({ name, size, mediaType, savedPath, sha256 });
  const at = (minutes: number) => new Date(yesterday.getTime() + minutes * 60_000).toISOString();
  const entries = [
    { kind: "message", id: "kept-1", at: at(0), by: "person", text: "Here are the trip photo, the lease and two files from my old setup.", via: null, attachments: [file("trip.jpg", "image/jpeg", 482_113), file("lease.pdf", "application/pdf", 1_240_000), file("old setup.command", "", 61), file("page.html", "text/html", 25), file("changed.pdf", "application/pdf", 300, path.join(keptFolder, "changed.pdf"), sha256Of("the lease as it was sent"))] },
    { kind: "message", id: "kept-2", at: at(1), by: "surehand", text: "Got them. The lease starts on 1 March.", via: null },
    // What a thread that was edited by hand, or a bug, could say: none of these is a file kept from a chat.
    { kind: "message", id: "kept-3", at: at(2), by: "person", text: "", via: null, attachments: [file("stray.txt", "text/plain", 44, "stray.txt"), file("shortcut.txt", "text/plain", 24), file("hosts", "text/plain", 1_000, path.join("From chats", "..", "..", "..", "etc", "hosts"))] },
  ];
  await mkdir(path.join(data, "app"), { recursive: true });
  await writeFile(path.join(data, "app", "thread.jsonl"), entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
}

/** A file made inside the page, as a person's paste or drop makes one: from bytes, from a drawn picture, or all zeros for a big one. */
type FileSpec =
  | { readonly kind: "bytes"; readonly name: string; readonly type: string; readonly base64: string }
  | { readonly kind: "drawn"; readonly name: string; readonly type: string; readonly width: number; readonly height: number; readonly seeThrough: boolean }
  | { readonly kind: "zeros"; readonly name: string; readonly type: string; readonly bytes: number };
const bytes = (name: string, type: string, content: Buffer): FileSpec => ({ kind: "bytes", name, type, base64: content.toString("base64") });

/** Puts files in the box the way a paste does, or drags them over the window and drops them. */
async function give(page: Page, how: "paste" | "drag_over" | "drag_away" | "drop", specs: readonly FileSpec[]): Promise<void> {
  await page.evaluate(
    async ({ how, specs }) => {
      const data = new DataTransfer();
      for (const spec of specs) {
        let blob: Blob;
        if (spec.kind === "bytes") blob = new Blob([Uint8Array.from(atob(spec.base64), (character) => character.charCodeAt(0))], { type: spec.type });
        else if (spec.kind === "zeros") blob = new Blob([new Uint8Array(spec.bytes)], { type: spec.type });
        else {
          const canvas = new OffscreenCanvas(spec.width, spec.height);
          const context = canvas.getContext("2d")!;
          if (spec.seeThrough) {
            context.fillStyle = "#2e7d32";
            context.beginPath();
            context.arc(spec.width / 2, spec.height / 2, Math.min(spec.width, spec.height) / 2 - 10, 0, Math.PI * 2);
            context.fill();
          } else {
            const gradient = context.createLinearGradient(0, 0, spec.width, spec.height);
            gradient.addColorStop(0, "#2e7d32");
            gradient.addColorStop(1, "#f4b400");
            context.fillStyle = gradient;
            context.fillRect(0, 0, spec.width, spec.height);
          }
          blob = await canvas.convertToBlob({ type: spec.type });
        }
        data.items.add(new File([blob], spec.name, { type: spec.type }));
      }
      const box = document.querySelector("#message")!;
      if (how === "paste") box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      else if (how === "drag_away") document.dispatchEvent(new DragEvent("dragleave", { dataTransfer: data, bubbles: true, cancelable: true }));
      else for (const type of how === "drop" ? ["dragenter", "dragover", "drop"] : ["dragenter", "dragover"]) box.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
    },
    { how, specs },
  );
}

/** A picture's width and height, from a PNG's header or a JPEG's start of frame. */
function pictureSize(file: Buffer): { width: number; height: number } | null {
  if (file.subarray(1, 4).toString("latin1") === "PNG") return { width: file.readUInt32BE(16), height: file.readUInt32BE(20) };
  for (let at = 2; at + 9 < file.length; at += 2 + file.readUInt16BE(at + 2)) {
    const marker = file[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: file.readUInt16BE(at + 7), height: file.readUInt16BE(at + 5) };
  }
  return null;
}
const dayInLosAngeles = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());
const savedFile = (name: string) => readFile(path.join(toolsFolder, "From chats", dayInLosAngeles, name));

const model = await standInModel().catch(() => null);
if (!model) {
  note("FAILED: LM Studio's port (1234) is in use: close LM Studio, then run this again.");
  process.exit(1);
}
model.seesPictures = true;
const opened = path.join(out, "opened.jsonl");
const wordsOf = (what: string) => `“${what}”`;
try {
  const { running, page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, seed, { SUREHAND_ATTACH_FOR_THIS_RUN: [photo, notes].join(path.delimiter), SUREHAND_OPENED_FOR_THIS_RUN: opened });
  try {
    const box = page.getByRole("textbox", { name: /^Message / });
    await box.waitFor({ timeout: 60_000 });
    await page.locator("#thread .message").first().waitFor({ timeout: 20_000 });
    const chips = page.locator("#attached li.chip");
    const chipNames = () => chips.locator(".chip-name").allInnerTexts();
    const said = page.locator('[data-notice="files"] p');

    // The paperclip: a button with a name, reached by keyboard (Shift+Tab from the box), pressed with Enter.
    const attach = page.getByRole("button", { name: "Attach a file" });
    check((await attach.count()) === 1 && (await attach.isEnabled()), "the paperclip is a button named Attach a file");
    await box.focus();
    await page.keyboard.press("Shift+Tab");
    check(await attach.evaluate((each) => each === document.activeElement), "the keyboard reaches the paperclip, just before the box");
    await page.keyboard.press("Enter");
    await chips.nth(1).waitFor({ timeout: 20_000 });
    check((await chipNames()).join(", ") === "photo.jpg, notes.txt", `the paperclip's two files are chips: ${(await chipNames()).join(", ")}`);
    const photoChip = chips.nth(0);
    check((await photoChip.locator("img.chip-thumb").evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)) && (await chips.nth(1).locator("img").count()) === 0, "a picture's chip has its thumbnail, a text file's only its glyph");
    check(/^\d+(\.\d)? (KB|MB)$/.test(await photoChip.locator(".chip-size").innerText()), `a chip says its size: ${await photoChip.locator(".chip-size").innerText()}`);

    // Pasted: words go in as always; a see-through picture is a chip.
    const wordsOnly = await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData("text/plain", "hello");
      return document.querySelector("#message")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    check(wordsOnly && (await chips.count()) === 2, "words pasted still paste: the box's own paste isn't taken over");
    // A picture that only declares 20,000 px a side: refused from its header, in the core's words, and takes no place.
    await give(page, "paste", [bytes("bomb.png", "image/png", Buffer.from(pngHeader(20_000, 20_000)))]);
    await said.waitFor({ timeout: 10_000 });
    check((await said.innerText()).includes(pictureTooBigRefusal("bomb.png").why) && (await chips.count()) === 2, "a picture declaring 20,000 px a side is refused from its header, in the core's words, and takes no place");
    await page.locator('[data-notice="files"] button').click();
    const longName = "company-logo-for-the-spring-trip-we-took-to-the-coast-in-2026.png";
    await give(page, "paste", [{ kind: "drawn", name: longName, type: "image/png", width: 400, height: 300, seeThrough: true }]);
    await chips.nth(2).waitFor({ timeout: 20_000 });
    check((await chipNames())[2] === longName, "a pasted picture is a chip, its long name cut short on screen and whole in its tooltip");
    check((await chips.nth(2).locator(".chip-name").getAttribute("title")) === longName, "the chip's tooltip carries the whole name");

    // Dragged over the window, then dropped: a WebP, decoded by the page, and a PDF.
    await give(page, "drag_over", [bytes("invoice.pdf", "application/pdf", invoice)]);
    check((await page.locator(".composer-bar.dropping").count()) === 1 && (await box.getAttribute("placeholder")) === "Drop files to attach them", "a file dragged over the window shows the box as where it goes");
    await page.screenshot({ path: path.join(out, "drag-over.png") });
    await give(page, "drag_away", [bytes("invoice.pdf", "application/pdf", invoice)]);
    check((await page.locator(".composer-bar.dropping").count()) === 0 && /^Message /.test((await box.getAttribute("placeholder")) ?? ""), "dragged away, the box is as it was");
    await give(page, "drop", [{ kind: "drawn", name: "banner.webp", type: "image/webp", width: 800, height: 300, seeThrough: false }, bytes("invoice.pdf", "application/pdf", invoice)]);
    await chips.nth(4).waitFor({ timeout: 20_000 });
    check((await chipNames()).slice(3).join(", ") === "banner.jpg, invoice.pdf", `a dropped WebP is read by the page and scaled as a JPEG, a PDF is a chip: ${(await chipNames()).slice(3).join(", ")}`);
    check((await page.locator("#attached").isVisible()) && (await chips.count()) === 5, "five files are the most a message takes");

    // Over the limits: the core's own words, said before a byte is read.
    const sixth = admitFiles([{ name: "extra.md", mediaType: "text/markdown", size: 10 }], 0).refusal!;
    await give(page, "paste", [bytes("extra.md", "text/markdown", Buffer.from("# a sixth"))]);
    await said.waitFor({ timeout: 10_000 });
    check((await said.innerText()).includes(sixth) && sixth.startsWith("“extra.md” is more than the 5 files hubnx Agent takes in one message."), "a sixth file is refused in the core's words, saying what is accepted");
    check((await chips.count()) === 5, "and takes no place");
    await give(page, "drop", [{ kind: "zeros", name: "big.pdf", type: "application/pdf", bytes: 21 * 1024 * 1024 }, bytes("all.zip", "application/zip", Buffer.from("PK"))]);
    await page.waitForFunction(() => document.querySelector('[data-notice="files"]')?.textContent?.includes("big.pdf"), undefined, { timeout: 10_000 });
    const refusal = await said.innerText();
    check(refusal.includes("“big.pdf” is over 20 MB.") && refusal.includes("“all.zip” isn't a kind of file hubnx Agent reads.") && refusal.split(acceptedFilesLine).length === 2, "a file over 20 MB and a kind that isn't read are refused in the core's words, what is accepted said once");
    check((await chips.count()) === 5, "and neither takes a place");

    // The chips and the notice, at every size, light and dark.
    const fits: string[] = [];
    await shootEverySize(running, page, out, "composer-chips", {
      afterResize: async () => {
        const layout = await page.evaluate(() => ({ width: window.innerWidth, scrolls: document.documentElement.scrollWidth > window.innerWidth, tray: document.querySelector("#attached")!.getBoundingClientRect().height, box: document.querySelector("#composer")!.getBoundingClientRect() }));
        // Nothing sticks out sideways at any size, and on a phone the five chips are one row, not a stack that takes the screen.
        if (layout.scrolls) fits.push(`${layout.width} px wide: the page scrolls sideways`);
        if (layout.width <= 520 && layout.tray > 64) fits.push(`${layout.width} px wide: the chips are ${Math.round(layout.tray)} px tall`);
      },
    });
    check(fits.length === 0, fits.length === 0 ? "at every size nothing sticks out sideways, and on a phone the chips are one row" : fits.join("; "));
    check((await page.locator(".chip-remove").first().evaluate((each) => each.getBoundingClientRect().width)) >= 44, "× is a 44 px target");
    const heights = await chips.evaluateAll((each) => each.map((one) => Math.round(one.getBoundingClientRect().height)));
    check(new Set(heights).size === 1, `every chip is one height: ${heights.join(", ")} px`);

    // A GIF, read by the page: a chip; × takes it away by keyboard, and the box takes the focus back.
    await page.locator(".chip-remove").last().focus();
    await page.keyboard.press("Enter");
    check((await chips.count()) === 4 && (await box.evaluate((each) => each === document.activeElement)), "× removes a chip from the keyboard and returns to the box");
    await give(page, "drop", [bytes("animation.gif", "image/gif", await readFile(gif))]);
    await chips.nth(4).waitFor({ timeout: 20_000 });
    check(/^animation\.(png|jpg)$/.test((await chipNames())[4] ?? ""), `a GIF's first frame is a chip: ${(await chipNames())[4]}`);
    await page.getByRole("button", { name: "Remove animation.png" }).or(page.getByRole("button", { name: "Remove animation.jpg" })).click();
    await give(page, "drop", [bytes("invoice.pdf", "application/pdf", invoice)]);
    await chips.nth(4).waitFor({ timeout: 20_000 });
    check((await chipNames()).join(", ") === `photo.jpg, notes.txt, ${longName}, banner.jpg, invoice.pdf`, `five files again: ${(await chipNames()).join(", ")}`);

    // Sent: the box and its chips are cleared, the conversation shows the message with its five chips.
    await box.fill("What is in these?");
    const repliesBefore = await page.locator("#thread .message.surehand").count();
    await box.press("Enter");
    await page.locator("#thread .message.surehand").nth(repliesBefore).waitFor({ timeout: 60_000 });
    check((await chips.count()) === 0 && !(await page.locator("#attached").isVisible()) && (await box.inputValue()) === "", "sent, the box and its chips are empty");
    const sent = page.locator("#thread .message.person").last();
    check((await sent.locator(".message-files .chip").count()) === 5 && (await sent.locator(".said").innerText()) === "What is in these?", "the conversation shows the message with its five chips");
    const reply = await page.locator("#thread .message.surehand").last().innerText();
    const longSide = pictureSize(await savedFile("photo.jpg"));
    check(reply.includes(`the text ${wordsOf("What is in these?")}`) && reply.includes("image/jpeg, 2048x1365 pixels"), `the model got the 3,000 px photo at 2,048 px, as a JPEG: “${reply}”`);
    check(longSide?.width === 2048 && longSide.height === 1365, `and it's kept at that size: ${longSide?.width}x${longSide?.height}`);
    check(reply.includes(`the picture ${wordsOf(longName)}`) && reply.includes("image/png, 400x300 pixels"), "the see-through picture went as a PNG at its own size");
    const logo = await savedFile(longName);
    check(logo[25] === 6, "and is kept as a PNG with its see-through part");
    check(reply.includes(`the picture ${wordsOf("banner.jpg")}`), "the WebP went as a JPEG named for what it became");
    check(/the PDF “invoice\.pdf” with \d{2,} characters/.test(reply) && /the file “notes\.txt” with \d{2,} characters/.test(reply), "the PDF's words and the text file's reached the model");
    const keptNames = await readdir(path.join(toolsFolder, "From chats", dayInLosAngeles));
    check(["photo.jpg", "notes.txt", longName, "banner.jpg", "invoice.pdf"].every((name) => keptNames.includes(name)), `every file is kept under From chats/${dayInLosAngeles}/`);
    const thread = (await readFile(path.join(dataFolder, "app", "thread.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { by?: string; attachments?: { name: string; savedPath: string }[] });
    const kept = thread.filter((entry) => entry.by === "person").at(-1)?.attachments ?? [];
    check(kept.length === 5 && kept.every((file) => file.savedPath.startsWith(`From chats${path.sep}${dayInLosAngeles}${path.sep}`)), "the thread keeps each file's place, inside From chats");
    await shootEverySize(running, page, out, "conversation-sent", { afterResize: () => sent.scrollIntoViewIfNeeded() });

    // The conversation's chips: a picture or a PDF opens; any other kind is shown in its folder, never opened.
    const record = async () => (await readFile(opened, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { action: string; path: string });
    const press = async (name: string | RegExp) => {
      const before = (await record()).length;
      await page.getByRole("button", { name }).first().click();
      for (let tries = 0; tries < 50 && (await record()).length === before; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
      return (await record()).slice(before);
    };
    check(JSON.stringify((await press(/^photo\.jpg, .*Opens it/)).map((each) => each.action)) === '["open"]', "pressing a picture's chip opens it");
    check(JSON.stringify((await press(/^invoice\.pdf, .*Opens it/)).map((each) => each.action)) === '["open"]', "pressing a PDF's chip opens it");
    check(JSON.stringify((await press(/^notes\.txt, .*Shows it in its folder/)).map((each) => each.action)) === '["show"]', "pressing a text file's chip shows it in its folder, and doesn't open it");
    const command = await press(/^old setup\.command, .*Shows it in its folder/);
    check(command.length === 1 && command[0]!.action === "show", "a script is only shown in its folder, never run");
    const html = await press(/^page\.html, .*Shows it in its folder/);
    check(html.length === 1 && html[0]!.action === "show", "a web page is only shown in its folder, never loaded");
    // What is opened is a fresh copy in the data folder, with the bytes that were sent, never the file the sandbox can write.
    const trip = (await press(/^trip\.jpg, .*Opens it/)).at(0);
    check(trip?.action === "open" && path.dirname(path.dirname(trip.path)) === path.join(dataFolder, "app", "opened") && path.basename(trip.path) === "trip.jpg" && (await readFile(trip.path, "utf8")) === "x", `a file kept in an earlier conversation opens as a fresh copy in the data folder: ${trip?.path}`);
    check(!(trip?.path ?? "").startsWith(toolsFolder), "and never the file in the files folder");

    // A file changed since it was sent is neither opened nor shown.
    const beforeChanged = (await record()).length;
    await page.getByRole("button", { name: /^changed\.pdf/ }).first().click();
    await said.waitFor({ timeout: 10_000 });
    check((await said.innerText()).startsWith("That file was changed after it was sent, so hubnx Agent won't open or show it."), `a file changed since it was sent is refused: “${await said.innerText()}”`);
    await page.locator('[data-notice="files"]').getByRole("button", { name: "Dismiss" }).click();
    await new Promise((resolve) => setTimeout(resolve, 300));
    check((await record()).length === beforeChanged, "and is neither opened nor shown");

    // Paths that aren't files kept from a chat: refused, said, logged, never opened or shown.
    const recorded = (await record()).length;
    for (const name of [/^stray\.txt/, /^shortcut\.txt/, /^hosts/]) {
      await page.getByRole("button", { name }).first().click();
      await said.waitFor({ timeout: 10_000 });
      check((await said.innerText()).startsWith("That file isn't one hubnx Agent kept from a chat, so it isn't opened."), `a chip for ${String(name).slice(2, 10)}… is refused: “${await said.innerText()}”`);
      await page.locator('[data-notice="files"]').getByRole("button", { name: "Dismiss" }).click();
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    check((await record()).length === recorded, "none of them was opened or shown");
    const log = await readFile(path.join(dataFolder, "app", "logs", "surehand.log"), "utf8").catch(() => "");
    check((log.match(/surehand_attachment_open_refused/g) ?? []).length >= 4, "each refusal is in the log as surehand_attachment_open_refused");
    check(log.includes(`surehand_attachment_changed: ${path.join(keptFolder, "changed.pdf")}`), "and the changed file by its own event, surehand_attachment_changed");
    const older = page.locator("#thread .message").nth(0);
    await shootEverySize(running, page, out, "conversation-kept", { afterResize: () => older.scrollIntoViewIfNeeded() });

    // Files alone are a message; an AI that can't see pictures says so, and the message and its files stay.
    model.seesPictures = false;
    await attach.click();
    await chips.nth(1).waitFor({ timeout: 20_000 });
    const messagesBefore = await page.locator("#thread .message").count();
    await box.press("Enter");
    await page.locator("#thread .message").nth(messagesBefore + 1).waitFor({ timeout: 60_000 });
    check((await page.locator("#thread .message.person").last().locator(".message-files .chip").count()) === 2, "files alone are a message, with their chips");
    check((await page.locator("#thread .message.surehand").last().innerText()).includes("This AI can't see pictures. Choose one that can in Settings, or describe it."), "an AI that can't see pictures says so, and the message with its files is still there");
    await shootEverySize(running, page, out, "cannot-see", { afterResize: () => page.locator("#thread .message").last().scrollIntoViewIfNeeded() });
  } finally {
    await close();
  }
  for (let tries = 0; tries < 50 && leftRunning().length > 0; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
  check(leftRunning().length === 0, "after Quit, no app process is left");
} catch (error) {
  failed = true;
  note(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  model.close();
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
