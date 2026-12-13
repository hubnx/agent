// What an approval card says and offers on a chat channel, decided once for every channel (docs/decisions/v1-screens.md
// › Step 1): its lines in order and its buttons. A channel draws the lines in its own format (Telegram's HTML,
// Discord's Markdown) and gives the buttons its own wire form; what is on the card, what's cut and what each choice
// means never differs between them. The card's fixed lines (facts, source, deadline) come from `cardLines`.

import type { AskedCard } from "../agent/guard.ts";
import { cardLines } from "./channel.ts";

export type Choice = "yes_once" | "no" | "yes_always" | "show_all";
export type ChoiceButton = { readonly text: string; readonly choice: Choice };

/** What a line is, for the channel to draw: titles bold, a card's values set apart, code kept as it was written. */
export type CardLine =
  | { readonly kind: "title"; readonly text: string }
  /** A line with its amounts, times and addresses set apart (channels/card-values.ts). */
  | { readonly kind: "values"; readonly text: string }
  | { readonly kind: "plain"; readonly text: string }
  | { readonly kind: "warning"; readonly text: string }
  /** The text the action would send or save, shown as it is. */
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "recipient"; readonly address: string }
  /** One send of a batch, as its own card would say it. */
  | { readonly kind: "item"; readonly number: number; readonly summary: string; readonly lead: string | null; readonly content: string | null; readonly facts: string | null };

export type CardLayout = {
  /** The card as first shown. */
  readonly lines: readonly CardLine[];
  /** The card as it reads once all of it has been sent (the same when nothing was cut). */
  readonly linesOnceWhole: readonly CardLine[];
  /** The buttons as first shown: a card cut short offers only "Show all" and no, so nothing is approved unread. */
  readonly rows: readonly (readonly ChoiceButton[])[];
  /** The buttons once it has been shown whole. */
  readonly rowsOnceWhole: readonly (readonly ChoiceButton[])[];
};

/** How much of a card one message can show: the channel's own limits, from its message size. */
export type CardLimits = {
  /** The most characters of the card's text shown on it; more is cut, with "Show all" before a yes is offered. */
  readonly longestContent: number;
  /** A batch's item shows its text whole up to this; if one is longer the batch is answered on the computer. */
  readonly longestBatchItem: number;
};

const thisIsItsStart = "This is its start: Show all sends the rest, then you can say yes.";
const itsWholeTextIsBelow = "Its whole text is in the messages below.";

export function cardLayout(card: AskedCard, limits: CardLimits): CardLayout {
  const fixed = cardLines(card);
  const lines: CardLine[] = [{ kind: "title", text: card.summary }, ...(card.lead ? [{ kind: "values", text: card.lead } as const] : [])];
  // A batch: each item as its own card would say it; picking some needs the window (v1-step5.md › 5b). Each item
  // whole, or (one too long for a message) the batch answered on the computer: never a yes over text the person
  // wasn't shown (step 5's review, S3).
  const batchTooLong = (card.batch ?? []).some((item) => item.content !== null && Array.from(item.content).length > limits.longestBatchItem);
  for (const [index, item] of (card.batch ?? []).entries()) lines.push({ kind: "item", number: index + 1, summary: item.summary, lead: item.lead, content: item.content && !batchTooLong ? item.content : null, facts: item.facts.length > 0 ? item.facts.join(" · ") : null });
  if (card.batch) lines.push({ kind: "plain", text: batchTooLong ? "Some of these are too long to show here: read and answer them in hubnx Agent on your computer." : "To send only some of them, use hubnx Agent on your computer." });
  // Too long to show whole on the card: its start, and "Show all" before a yes is offered (the roadmap's debt row).
  const cut = card.content !== null && Array.from(card.content).length > limits.longestContent;
  if (card.content) lines.push({ kind: "code", text: cut ? `${Array.from(card.content).slice(0, limits.longestContent).join("")}…` : card.content });
  // Where the card says how it's read: its start for now, and once sent whole, where the rest is (telegram 12).
  const cutAt = lines.length;
  if (cut) lines.push({ kind: "plain", text: thisIsItsStart });
  // No To line where the title already names the one recipient, or a fact lists them (decision 5).
  if (card.recipient && !card.summary.includes(card.recipient) && !fixed.facts.some((fact) => fact.startsWith("To: "))) lines.push({ kind: "recipient", address: card.recipient });
  if (fixed.facts.length > 0) lines.push({ kind: "values", text: fixed.facts.join(" · ") });
  if (fixed.warning) lines.push({ kind: "warning", text: fixed.warning });
  if (fixed.source) lines.push({ kind: "plain", text: fixed.source });
  lines.push({ kind: "plain", text: fixed.deadline });
  // Settings live on the computer: the card says where, since a chat can't open them.
  if (card.changeSetting === "monthly_cap") lines.push({ kind: "plain", text: "The cap can be changed in hubnx Agent's Settings on your computer." });
  // Editing the text or saving a draft needs the window (v1-step5.md › 5b): said, so the person knows they can.
  if (card.editable || card.offerDraft) lines.push({ kind: "plain", text: "To edit it or save it as a draft, use hubnx Agent on your computer." });

  const no: ChoiceButton = { text: card.no, choice: "no" };
  const answers: ChoiceButton[][] = [[{ text: card.yes, choice: "yes_once" }, no]];
  if (card.offerAlways) answers.push([{ text: card.offerAlways, choice: "yes_always" }]);
  const rows = batchTooLong ? [[no]] : cut ? [[{ text: "Show all", choice: "show_all" } as const, no]] : answers;
  const linesOnceWhole = cut ? [...lines.slice(0, cutAt), { kind: "plain", text: itsWholeTextIsBelow } as const, ...lines.slice(cutAt + 1)] : lines;
  return { lines, linesOnceWhole, rows, rowsOnceWhole: answers };
}

// A button carries `a1:<random card id>:<choice letter>`: short enough for Telegram's 64 bytes and Discord's 100.
const choiceLetters = { yes_once: "y", no: "n", yes_always: "a", show_all: "s" } as const satisfies Record<Choice, string>;

export function choiceData(cardId: string, choice: Choice): string {
  return `a1:${cardId}:${choiceLetters[choice]}`;
}

/** A button's data read back; null when it isn't a card's choice (the choice is undefined when its letter isn't one). */
export function readChoiceData(data: string): { readonly cardId: string; readonly choice: Choice | undefined } | null {
  const [version, cardId, letter] = data.split(":");
  if (version !== "a1" || !cardId) return null;
  return { cardId, choice: (Object.keys(choiceLetters) as Choice[]).find((choice) => choiceLetters[choice] === letter) };
}

export function choicesOf(rows: readonly (readonly ChoiceButton[])[]): ReadonlySet<Choice> {
  return new Set(rows.flat().map((button) => button.choice));
}
