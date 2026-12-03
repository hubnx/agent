// A conversation brought in from another app, as the readable file an import keeps (docs/port/imports.md › 5): a
// title, the date, then each message as a paragraph naming who said it. One shape for every source.

import { maskSecrets } from "../safety/secrets.ts";

export type SaidMessage = { readonly who: string; readonly at: Date | null; readonly text: string };

export type Conversation = {
  readonly id: string;
  readonly title: string | null;
  readonly startedAt: string | null;
  /** The title when there's none: "A conversation with ChatGPT". */
  readonly fallbackTitle: string;
  readonly said: readonly SaidMessage[];
};

/** What was left out, by kind, for the report's sum: "tool results", "the model's reasoning". */
export type LeftOut = Map<string, number>;

export function countLeftOut(leftOut: LeftOut, kind: string, count = 1): void {
  leftOut.set(kind, (leftOut.get(kind) ?? 0) + count);
}

/** A time given in milliseconds as a date, or null when it isn't one a calendar has (1e17, Infinity). */
export function dateOf(milliseconds: unknown): Date | null {
  if (typeof milliseconds !== "number" || !Number.isFinite(milliseconds)) return null;
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Text as it can be kept and searched: lone halves of a character repaired, as `toWellFormed` does. */
export function wellFormed(text: string): string {
  return text.toWellFormed();
}

/** Each message as one string, for the ledger: a later import compares these to bring only new messages. */
export function messageParts(conversation: Conversation): string[] {
  return conversation.said.map((message) => `${message.who}: ${message.text}`);
}

/**
 * The kept file's text, from message `from` on. Keys in it are masked: kept files are searched by the model, and a
 * key reaches hubnx Agent only through its own yes.
 */
export function renderConversation(conversation: Conversation, from = 0): string {
  const heading = `# ${maskSecrets(wellFormed(conversation.title ?? conversation.fallbackTitle))}${conversation.startedAt ? ` (${conversation.startedAt.slice(0, 10)})` : ""}`;
  const note = from > 0 ? [`(Continued: its first ${from.toLocaleString("en")} messages came over in an earlier import.)`] : [];
  const paragraphs = conversation.said.slice(from).map((message) => `**${message.who}**${message.at ? ` (${message.at.toISOString().slice(0, 16).replace("T", " ")} UTC)` : ""}: ${maskSecrets(wellFormed(message.text))}`);
  return `${[heading, ...note, ...paragraphs].join("\n\n")}\n`;
}
