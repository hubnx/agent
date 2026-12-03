// A card asked on every channel the person might answer on (docs/decisions/v1-step3.md › 3a: a card answered on
// either). The first answer wins; the other channels end the card with that answer, never as withdrawn, and every
// copy says where it was answered. A channel that can't ask now (Telegram not paired yet) isn't asked; one whose ask
// fails drops out, and only the first channel's failing fails the ask.
import { randomUUID } from "node:crypto";
import type { AskedCard, PersonAnswer } from "../agent/guard.ts";
import type { Channel, Delivery } from "../channels/channel.ts";

export async function askEverywhere(channels: readonly Channel[], card: AskedCard, signal: AbortSignal, delivery: (channel: Channel) => Delivery): Promise<PersonAnswer> {
  const asking = new AbortController();
  const stop = () => asking.abort();
  signal.addEventListener("abort", stop, { once: true });
  // A turn already stopped (a /stop just before): the card is withdrawn as it's shown (step 3's review, telegram 3).
  if (signal.aborted) asking.abort();
  const askId = randomUUID();
  try {
    // The turn's own channel is always asked, so a card nobody can answer fails as it did before.
    const showing = channels.filter((channel, index) => index === 0 || (channel.canAsk?.() ?? true));
    const asked = showing.map((channel) =>
      channel.askPerson(card, asking.signal, { ...delivery(channel), alsoAskedOn: showing.filter((other) => other !== channel).map((other) => other.name), askId }).then((answer) => ({ channel, answer })),
    );
    for (const each of asked.slice(1)) each.catch(() => undefined);
    // A copy that couldn't be shown (Telegram refused or couldn't be reached) while another still waits: said where it
    // waits, and, as far as it can be, where it failed, never dropped without a word (step 3's review, telegram 4).
    asked.forEach((each, index) =>
      each.catch((error: unknown) => {
        const failed = showing[index]!;
        const others = showing.filter((other) => other !== failed);
        if (others.length === 0 || signal.aborted || asking.signal.aborted) return;
        const why = error instanceof Error ? error.message : String(error);
        for (const other of others) void other.tell(`A card couldn't be shown on ${failed.name} (${why}): it's here, waiting for your answer.`).catch(() => undefined);
        void failed.tell("A card couldn't be shown here: answer it in hubnx Agent on your computer.").catch(() => undefined);
      }),
    );
    const { channel, answer } = await Promise.any(asked).catch(() => asked[0]!);
    // A stop withdraws every copy itself: it's no one's answer, so no copy says where it was given (core 7).
    if (!signal.aborted) for (const other of showing) if (other !== channel) other.answeredElsewhere?.(askId, answer, channel.name);
    return answer;
  } finally {
    signal.removeEventListener("abort", stop);
    // A channel that can't take an answer from elsewhere stops waiting here.
    asking.abort();
  }
}
