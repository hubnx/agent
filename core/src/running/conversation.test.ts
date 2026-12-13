// The one conversation across channels, with stand-in sessions and channels: step 1's fresh review (2026-11-14;
// v1-app.md › Step 1's review). Each test names the finding it guards.
import { describe, expect, it } from "vitest";
import type { AskPerson } from "../agent/guard.ts";
import type { openSession, SessionReply } from "../agent/session.ts";
import type { Channel, IncomingMessage } from "../channels/channel.ts";
import { readPdf, type PdfLimits } from "../channels/pdf.ts";
import { slowToReadPdf } from "../channels/testing/pdf-fixture.ts";
import { cannotSeePicturesWords, type PictureSight } from "../models/index.ts";
import { cardOutcomes } from "./card-outcomes.ts";
import { personConversation } from "./conversation.ts";
import { statusTracker } from "./status.ts";

type Session = ReturnType<typeof openSession>;
const replied = (text: string): SessionReply => ({ kind: "turn_ended", outcome: { ended: "replied", text }, notice: null, compacted: false, compactionFailed: null, logRepaired: false, answeredAfterCrash: 0, savedToMemory: [], memoryFull: [], receipt: [], cost: { usd: 0, unpriced: false } });
const message = (text: string): IncomingMessage => ({ content: [{ type: "text", text }], sentAt: new Date(), edited: false, outsideContent: null });

function channel(name: string, options: { readonly showMs?: number } = {}) {
  const told: string[] = [];
  const made: Channel = {
    name,
    start: async () => undefined,
    stop: async () => undefined,
    closing: () => undefined,
    tell: async (text) => void told.push(text),
    askPerson: async () => "no",
    lateBy: () => null,
    ...(options.showMs !== undefined ? { show: () => new Promise<void>((resolve) => setTimeout(resolve, options.showMs)) } : {}),
  };
  return { told, channel: made };
}

/** Stand-in sessions that record what each conversation was sent; opening one can be made slow. */
function sessions(openMs: (conversation: number) => number = () => 0) {
  const sent: [number, string][] = [];
  const open = async (conversation: number, _askPerson: AskPerson): Promise<Session> => {
    await new Promise((resolve) => setTimeout(resolve, openMs(conversation)));
    return {
      send: async (content: readonly { type: string; text?: string }[]) => {
        sent.push([conversation, content.map((part) => part.text ?? "").join("")]);
        return replied("ok");
      },
      stop: () => undefined,
    } as unknown as Session;
  };
  return { sent, open };
}

async function conversationWith(made: ReturnType<typeof sessions>, channels: readonly Channel[], sight: PictureSight = "yes") {
  return personConversation({ open: made.open, conversation: 1, saveConversation: async () => undefined, channels: () => channels, status: statusTracker(), cards: cardOutcomes(), receiptFor: async () => null, seesPictures: async () => sight });
}

describe("the one conversation (step 1's review)", () => {
  it("puts a message sent while /new opens the next conversation into the new one, where /stop reaches it (finding 5)", async () => {
    const made = sessions((conversation) => (conversation === 2 ? 300 : 0));
    const window = channel("the app");
    const conversation = await conversationWith(made, [window.channel]);
    const switching = conversation.answer(window.channel, message("/new"));
    const asked = conversation.answer(window.channel, message("Are you there?"));
    await Promise.all([switching, asked]);
    expect(made.sent).toEqual([[2, "Are you there?"]]);
  });

  // Review of 0.3, finding 3: a PDF being read is work Stop and closing can end, though no turn has begun.
  describe("a PDF being read", () => {
    const readingLimits: PdfLimits = { pages: 100, scanPictures: 5, pictureSide: 2048, pictureMaxPixels: 50_000_000, timeoutMs: 60_000, memoryBytes: 4 * 1024 ** 3 };
    /** Reading begun and under way (in an object, so waiting for it doesn't wait for the reading). */
    const startReading = async () => {
      const reading = readPdf(slowToReadPdf(40), readingLimits);
      await new Promise((resolve) => setTimeout(resolve, 300));
      return { reading };
    };

    it("is ended by /stop, which then doesn't say nothing was running", async () => {
      const window = channel("the app");
      const conversation = await conversationWith(sessions(), [window.channel]);
      const { reading } = await startReading();
      await conversation.answer(window.channel, message("/stop"));
      expect(await reading).toEqual({ kind: "gave_up", why: "stopped" });
      expect(window.told).toEqual([]);
    });

    it("is ended by closing", async () => {
      const conversation = await conversationWith(sessions(), [channel("the app").channel]);
      const { reading } = await startReading();
      conversation.close();
      expect(await reading).toEqual({ kind: "gave_up", why: "stopped" });
    });
  });

  it("takes the window's New conversation like any message: not once closing has begun (finding 5)", async () => {
    const made = sessions();
    const window = channel("the app");
    const conversation = await conversationWith(made, [window.channel]);
    conversation.close();
    expect(await conversation.newConversation(window.channel)).toBe("kept_for_restart");
    expect(window.told).toEqual([]);
  });

  it("starts no turn for a message whose showing elsewhere outlasted the start of closing (finding 6)", async () => {
    const made = sessions();
    const phone = channel("Telegram");
    const window = channel("the app", { showMs: 200 });
    const conversation = await conversationWith(made, [window.channel, phone.channel]);
    const answered = conversation.answer(phone.channel, message("Book the table"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    conversation.close();
    expect(await answered).toBe("kept_for_restart");
    expect(made.sent).toEqual([]);
  });
});

describe("a message with a picture (docs/decisions/0.3-features.md › 1)", () => {
  const withPicture: IncomingMessage = { content: [{ type: "text", text: "What is this?" }, { type: "image", mediaType: "image/png", base64: "AAAA" }], sentAt: new Date(), edited: false, outsideContent: "the file “a.png”" };

  it("is told an AI that can't see pictures can't, before anything is sent, and the conversation is untouched", async () => {
    const made = sessions();
    const window = channel("the app");
    const conversation = await conversationWith(made, [window.channel], "no");
    expect(await conversation.answer(window.channel, withPicture)).toBe("answered");
    expect(window.told).toEqual([cannotSeePicturesWords]);
    expect(made.sent).toEqual([]);
  });

  it("is sent when the AI sees pictures, and when it isn't known to (it is tried)", async () => {
    for (const sight of ["yes", "unknown"] as const) {
      const made = sessions();
      const window = channel("the app");
      const conversation = await conversationWith(made, [window.channel], sight);
      await conversation.answer(window.channel, withPicture);
      expect(made.sent).toHaveLength(1);
      expect(window.told).toEqual(["ok"]);
    }
  });

  it("never asks whether the AI sees pictures for a message without one", async () => {
    const made = sessions();
    const window = channel("the app");
    const conversation = await personConversation({
      open: made.open,
      conversation: 1,
      saveConversation: async () => undefined,
      channels: () => [window.channel],
      status: statusTracker(),
      cards: cardOutcomes(),
      receiptFor: async () => null,
      seesPictures: async () => {
        throw new Error("asked about pictures for a text message");
      },
    });
    await conversation.answer(window.channel, message("Hello"));
    expect(made.sent).toEqual([[1, "Hello"]]);
  });
});
