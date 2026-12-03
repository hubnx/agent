// A card asked on every channel (v1-step3.md › 3a) after step 3's review: a turn already stopped withdraws it at once
// (telegram 3); an answer elsewhere ends only that ask, by its own id (telegram 2), and a stop is no one's answer
// (core 7); a copy that couldn't be shown is said where the card still waits (telegram 4).
import { describe, expect, it } from "vitest";
import type { AskedCard, PersonAnswer } from "../agent/guard.ts";
import type { Asking, Channel } from "../channels/channel.ts";
import { askEverywhere } from "./ask-everywhere.ts";

const card = { callId: "c1", summary: "Send an email to Ann" } as unknown as AskedCard;

/** A channel whose card waits until its signal ends it, or `answer` says. */
function channel(name: string, options: { readonly fails?: string } = {}) {
  const told: string[] = [];
  const elsewhere: { askId: string; answer: PersonAnswer; on: string }[] = [];
  const askIds: string[] = [];
  let answer: ((value: PersonAnswer) => void) | null = null;
  const made = {
    name,
    told,
    elsewhere,
    askIds,
    answer: (value: PersonAnswer) => answer?.(value),
    askPerson: (_card: AskedCard, signal: AbortSignal, asking?: Asking) => {
      askIds.push(asking?.askId ?? "");
      if (options.fails) return Promise.reject(new Error(options.fails));
      return new Promise<PersonAnswer>((resolve) => {
        answer = resolve;
        if (signal.aborted) resolve("no");
        signal.addEventListener("abort", () => resolve("no"), { once: true });
      });
    },
    answeredElsewhere: (askId: string, value: PersonAnswer, on: string) => void elsewhere.push({ askId, answer: value, on }),
    tell: async (text: string) => void told.push(text),
  };
  return made as typeof made & Channel;
}

describe("asking on every channel", () => {
  it("withdraws a card at once when the turn was already stopped (telegram 3), and tells no copy it was answered (core 7)", async () => {
    const app = channel("the app");
    const telegram = channel("Telegram");
    const stopped = new AbortController();
    stopped.abort();
    expect(await askEverywhere([app, telegram], card, stopped.signal, () => ({ silent: false }))).toBe("no");
    expect([...app.elsewhere, ...telegram.elsewhere]).toEqual([]);
  });

  it("ends the other copies by this ask's own id, one id for every channel (telegram 2)", async () => {
    const app = channel("the app");
    const telegram = channel("Telegram");
    const asked = askEverywhere([app, telegram], card, new AbortController().signal, () => ({ silent: false }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    app.answer("yes_once");
    expect(await asked).toBe("yes_once");
    expect(app.askIds[0]).toBe(telegram.askIds[0]);
    expect(telegram.elsewhere).toEqual([{ askId: app.askIds[0], answer: "yes_once", on: "the app" }]);
  });

  it("says where the card still waits when a copy couldn't be shown (telegram 4)", async () => {
    const telegram = channel("Telegram", { fails: "Telegram couldn't be reached" });
    const app = channel("the app");
    const asked = askEverywhere([telegram, app], card, new AbortController().signal, () => ({ silent: false }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(app.told).toEqual(["A card couldn't be shown on Telegram (Telegram couldn't be reached): it's here, waiting for your answer."]);
    expect(telegram.told).toEqual(["A card couldn't be shown here: answer it in hubnx Agent on your computer."]);
    app.answer("no");
    expect(await asked).toBe("no");
  });
});
