// The values on a card set apart from its words (roadmap › Now and next 6.3, after Nod 0.9.3): an amount, a time or
// date, an address, a link, a quoted name. A glance finds what the yes would act on. Each channel draws them its own
// way: bold in the window, <b> on Telegram. Only how they're drawn changes, never the text.
//
// The values are found by pattern, in text that includes words other people wrote (an email's subject, a skill's
// description), so the pattern is built so that those words can't make a value of their own choosing (the cards
// review, 1): nothing inside a quote is bold (`safety/quoted-words.ts` keeps outside words from ending their quote),
// and an address is bold only as a whole token, never its first half. It also runs in time linear to the text, over
// no more than `longestExamined` characters, since it runs in the core for Telegram's cards and in the window at every
// redraw (the cards review, 2).

import { notInAddress } from "../email/address.ts";
import { quoteClose, quoteOpen } from "../safety/quoted-words.ts";

export type CardSpan = { readonly text: string; readonly value: boolean };

/** A card's line is looked at for values only this far; its rest stays plain (nobody glances at a line longer than this). */
const longestExamined = 500;
/** A quote this short is a quoted name (a schedule's); a longer one is somebody's words, left plain. */
const longestQuotedName = 80;

const months = "January|February|March|April|May|June|July|August|September|October|November|December";
const weekdays = "Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday";

const apostrophes = "'’";
/** A character of an address's local part: anything an address may hold (email/address.ts), apart from apostrophes. */
const mail = `[^${notInAddress}${apostrophes}]`;
/** A character of an address's domain, in any script: letters, digits, marks, underscore and hyphen. */
const domain = String.raw`[\p{L}\p{N}\p{M}_-]`;
/** An address's own characters, but for the ones that end a sentence (a full stop after it isn't part of it). */
const insideAddress = `[^${notInAddress}${apostrophes}.!?]`;

/** One pattern per kind of value, tried together so the earliest match wins (the first listed where two start together). */
const valuePattern = new RegExp(
  [
    // “Water”, a name the card quotes; any quote is taken whole, so nothing inside it is a value, and one never closed
    // takes the rest of the line.
    String.raw`${quoteOpen}[^${quoteClose}]*(?:${quoteClose}|$)`,
    // https://example.com/page, ending before trailing punctuation.
    String.raw`https?:\/\/[^\s"“”<>]+[^\s"“”<>.,;:!?)]`,
    // ann@example.com, o'brien@example.com, ann@example.com.еvil.example: the whole token (it starts where an address
    // starts and nothing but a sentence's end or an apostrophe follows its domain), or none of it.
    String.raw`(?<!${mail}|@)(?<!${mail}[${apostrophes}])${mail}+(?:[${apostrophes}]${mail}+)*@${domain}+(?:\.${domain}+)+(?![.!?]*(?:${insideAddress}|@))`,
    // $12.40, €3, £1,200.50, 40 USD, 4¢. A number starts only where it starts, not after a comma or point in it.
    String.raw`[$€£¥]\s?\d[\d,]*(?:\.\d+)?|(?<![,.])\b\d[\d,]*(?:\.\d+)?\s?(?:USD|EUR|GBP)\b|(?<![,.])\b\d+¢`,
    // Friday 13 November 2026, 13 November, November 13, 2026
    String.raw`\b(?:(?:${weekdays}),?\s)?\d{1,2}\s(?:${months})(?:\s\d{4})?\b|\b(?:(?:${weekdays}),?\s)?(?:${months})\s\d{1,2}(?:,\s\d{4})?\b`,
    // today at 8:05 AM, 17:30
    String.raw`\b(?:today|tomorrow|tonight)\sat\s\d{1,2}:\d{2}(?:\s?[AP]M)?\b|\b\d{1,2}:\d{2}(?:\s?[AP]M)?\b`,
  ].join("|"),
  "gu",
);

/** Whether a match is bold: a quote only when it's a short, closed one (a name), everything else always. */
function isValue(matched: string): boolean {
  if (!matched.startsWith(quoteOpen)) return true;
  const inside = Array.from(matched).length - 2;
  return matched.endsWith(quoteClose) && inside >= 1 && inside <= longestQuotedName;
}

/** The text in order, each piece marked as a value or not; joined, the pieces are the text unchanged. */
export function valueSpans(text: string): readonly CardSpan[] {
  const examined = text.length > longestExamined ? text.slice(0, longestExamined) : text;
  const spans: CardSpan[] = [];
  const add = (piece: string, value: boolean) => {
    if (piece === "") return;
    const last = spans.at(-1);
    if (!value && last && !last.value) spans[spans.length - 1] = { text: last.text + piece, value };
    else spans.push({ text: piece, value });
  };
  let at = 0;
  for (const match of examined.matchAll(valuePattern)) {
    const end = match.index + match[0].length;
    // A match that runs up to the cut may go on past it (a link, an address): never bold in part.
    const cutThrough = end === examined.length && examined.length < text.length;
    add(text.slice(at, match.index), false);
    add(match[0], !cutThrough && isValue(match[0]));
    at = end;
  }
  add(text.slice(at), false);
  return spans;
}
