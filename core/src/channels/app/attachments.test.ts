// A message from the window with files (docs/decisions/0.3-features.md › 1): each file is read for the AI, kept in the
// files folder, and shown in the thread as a chip the window can open later. Each test names the rule it guards.
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Attachment } from "../attachments.ts";
import type { IncomingMessage } from "../channel.ts";
import { pngWithin } from "../png.ts";
import { textPdf } from "../testing/pdf-fixture.ts";
import { appChannel, type WindowEvent } from "./channel.ts";
import type { ThreadEntry } from "./thread.ts";

let folder: string;
let files: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-app-attachments-"));
  files = `${folder}-files`;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(folder, { recursive: true, force: true });
  await rm(files, { recursive: true, force: true });
});

const picture: Attachment = { name: "receipt.png", mediaType: "image/png", bytes: pngWithin({ width: 2, height: 2, rgba: new Uint8Array(16).fill(200) }, 2048).bytes };
const pdf: Attachment = { name: "invoice.pdf", mediaType: "application/pdf", bytes: textPdf(["Total due 120 euros"]) };

function opened(toolsFolder = files) {
  const events: Extract<WindowEvent, { type: "entry" }>[] = [];
  const received: IncomingMessage[] = [];
  const channel = appChannel({
    dataFolder: folder,
    attachments: { toolsFolder, timeZone: "UTC" },
    now: () => new Date("2026-12-12T09:00:00Z"),
    onMessage: async (message) => {
      received.push(message);
      return "answered";
    },
    onEvent: (event) => {
      if (event.type === "entry") events.push(event);
    },
    onProblem: () => undefined,
  });
  return { channel, events, received };
}

const messages = (entries: readonly ThreadEntry[]) => entries.flatMap((entry) => (entry.kind === "message" ? [entry] : []));

describe("a message from the window with files", () => {
  it("records each file on the person's message (name, size, type, where it was saved) for a chip that opens it, kept for the next window", async () => {
    const { channel, events } = opened();
    await channel.say("What do these say?", [picture, pdf]);
    const expected = [
      { name: "receipt.png", size: picture.bytes.length, mediaType: "image/png", savedPath: join("From chats", "2026-12-12", "receipt.png") },
      { name: "invoice.pdf", size: pdf.bytes.length, mediaType: "application/pdf", savedPath: join("From chats", "2026-12-12", "invoice.pdf") },
    ];
    expect(messages(events.map((event) => event.entry))[0]).toMatchObject({ by: "person", text: "What do these say?", attachments: expected });
    await channel.stop();
    expect(messages(await opened().channel.thread())[0]).toMatchObject({ by: "person", attachments: expected });
    expect(await readFile(join(files, expected[1]!.savedPath))).toEqual(Buffer.from(pdf.bytes));
  });

  it("hands the AI the person's words, then each file's parts, with the files named as outside content", async () => {
    const { channel, received } = opened();
    await channel.say("What do these say?", [picture, pdf]);
    expect(received).toHaveLength(1);
    expect(received[0]!.outsideContent).toBe("the files “receipt.png” and “invoice.pdf”");
    expect(received[0]!.content.map((part) => part.type)).toEqual(["text", "text", "image", "text"]);
    expect(received[0]!.content[0]).toEqual({ type: "text", text: "What do these say?" });
    expect(received[0]!.content[3]).toMatchObject({ text: expect.stringContaining("Total due 120 euros") });
  });

  it("sends a file with no words, showing it as a message of its own", async () => {
    const { channel, events, received } = opened();
    await channel.say("   ", [pdf]);
    expect(messages(events.map((event) => event.entry))[0]).toMatchObject({ by: "person", text: "", attachments: [{ name: "invoice.pdf" }] });
    expect(received[0]!.content.every((part) => part.type === "text")).toBe(true);
  });

  it("sends a message with no files exactly as before: its words alone, no outside content", async () => {
    const { channel, received } = opened();
    await channel.say("  Hello  ");
    expect(received.map((message) => [message.content, message.outsideContent])).toEqual([[[{ type: "text", text: "Hello" }], null]]);
    expect(messages(await channel.thread())[0]).not.toHaveProperty("attachments");
    // The files folder is not even made for a message without files.
    await expect(stat(files)).rejects.toThrow();
  });

  it("says what isn't taken in one plain line and goes on with the rest", async () => {
    const { channel, events, received } = opened();
    await channel.say("Look at these", [{ name: "archive.zip", mediaType: "application/zip", bytes: new Uint8Array(8) }, pdf]);
    const told = messages(events.map((event) => event.entry)).filter((message) => message.by === "surehand");
    expect(told).toHaveLength(1);
    expect(told[0]!.text).toContain("“archive.zip” isn't a kind of file hubnx Agent reads. hubnx Agent reads pictures");
    expect(received[0]!.outsideContent).toBe("the file “invoice.pdf”");
  });

  it("answers a message of nothing but a file it can't take with that line, and starts no turn", async () => {
    const { channel, events, received } = opened();
    await channel.say("", [{ name: "voice.ogg", mediaType: "audio/ogg", bytes: new Uint8Array(8) }]);
    expect(received).toEqual([]);
    const shown = messages(events.map((event) => event.entry));
    expect(shown.map((message) => message.by)).toEqual(["person", "surehand"]);
    expect(shown[1]!.text).toContain("voice notes");
  });

  it("still sends what it read when the copy can't be kept, and says so, with a searchable event in the log", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // The files folder is a file, so nothing can be made inside it.
    const blocked = `${folder}-blocked`;
    await writeFile(blocked, "not a folder");
    try {
      const { channel, events, received } = opened(blocked);
      await channel.say("Read this", [pdf]);
      expect(received).toHaveLength(1);
      const told = messages(events.map((event) => event.entry)).filter((message) => message.by === "surehand");
      expect(told[0]!.text).toMatch(/They were read for this message, but hubnx Agent can't open them again later\.$/);
      expect(messages(events.map((event) => event.entry))[0]).not.toHaveProperty("attachments");
      expect(logged).toHaveBeenCalledWith(expect.stringMatching(/^surehand_attachment_not_saved: /));
    } finally {
      await rm(blocked, { force: true });
    }
  });
});
