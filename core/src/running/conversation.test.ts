// The one conversation across channels, with stand-in sessions and channels: step 1's fresh review (2026-11-14;
// v1-app.md › Step 1's review). Each test names the finding it guards.
import { describe, expect, it } from "vitest";
import type { AskPerson } from "../agent/guard.ts";
import type { openSession, SessionReply } from "../agent/session.ts";
import type { Channel, IncomingMessage } from "../channels/channel.ts";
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

async function conversationWith(made: ReturnType<typeof sessions>, channels: readonly Channel[]) {
  return personConversation({ open: made.open, conversation: 1, saveConversation: async () => undefined, channels: () => channels, status: statusTracker(), cards: cardOutcomes(), receiptFor: async () => null });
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
