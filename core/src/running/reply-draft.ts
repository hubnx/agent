// The person's reply as the AI writes it, for a channel that shows it growing (the window), so a long answer
// doesn't appear all at once after "Working: …" (roadmap › Debt; 0.1.1). Only the person's own conversation: a
// schedule's run is said whole, under its name. Nothing here is kept: the finished reply is said as a message, and
// the draft is withdrawn just before it.

import { withoutEchoedStamp } from "../agent/stamp.ts";

/** How often the growing reply is sent at most: smooth to read, and a long reply isn't sent thousands of times. */
const everyMs = 80;

/** A reply that so far could still be the time stamp a model sometimes copies ("[Tuesday 17 November …]"): held back. */
const maybeStamp = /^\s*\[[^\]\n]{0,80}$/;

export function replyDraft(show: (text: string | null) => void, timers: { readonly set: typeof setTimeout; readonly clear: typeof clearTimeout } = { set: setTimeout, clear: clearTimeout }) {
  let text = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let shown = false;

  function send(): void {
    timer = null;
    const said = withoutEchoedStamp(text);
    if (said.trim() === "" || maybeStamp.test(text)) return;
    shown = true;
    show(said);
  }

  return {
    /** A piece of the reply as it streams. */
    add(delta: string): void {
      text += delta;
      timer ??= timers.set(send, everyMs);
    },
    /** What was written won't be the reply (the AI went on to take a step, or the call is tried again), or the turn ended. */
    withdraw(): void {
      text = "";
      if (timer !== null) timers.clear(timer);
      timer = null;
      if (!shown) return;
      shown = false;
      show(null);
    },
  };
}
