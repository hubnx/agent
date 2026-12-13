// The person's time at the start of each message the model reads (the system prompt can't change, so the time can't
// live there), and the person's words without it, for a card's "You asked at 9:14: …".

import type { UserPart } from "../models/index.ts";

export function stampedWith(content: readonly UserPart[], at: Date, timeZone: string): readonly UserPart[] {
  const time = new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeStyle: "short", timeZone }).format(at);
  return [{ type: "text", text: `[${time}, ${timeZone}]` }, ...content];
}

const stamp = /^\[[^\[\]]+, [A-Za-z0-9_+\-/]+\]$/;

/** The words of a stamped message, its stamp left out, and what came from a file or a forwarded message too: those aren't the person's. */
export function personText(content: readonly UserPart[]): string {
  const first = content[0];
  const stamped = content.length > 1 && first?.type === "text" && stamp.test(first.text);
  return (stamped ? content.slice(1) : content).flatMap((part) => (part.type === "text" && part.cameFrom === undefined ? [part.text] : [])).join(" ").trim();
}

/**
 * A reply without a stamp the model copied from the person's messages to the start of its own (gpt-oss did,
 * 2026-11-17: "[Tuesday, 17 November 2026 at 14:06, America/Los_Angeles] Schedule set …"). Stripped from the text
 * the person sees and the log's own words; a provider's replay record keeps its original, untouched.
 */
export function withoutEchoedStamp(reply: string): string {
  const copied = echoedStamp.exec(reply);
  return copied ? reply.slice(copied[0].length).replace(/^\s+/, "") : reply;
}

// Exactly the stamp `stampedWith` writes ("[Tuesday 17 November 2026 at 14:06, Europe/Lisbon]", with or without the
// comma after the day), so a reply's own brackets ("[Lisbon, Portugal] is…") are never taken (agent finding 11).
const echoedStamp = /^\s*\[(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),? \d{1,2} [A-Z][a-z]+ \d{4} at \d{1,2}:\d{2}, [A-Za-z0-9_+\-/]+\][ \t]*\n?/;
