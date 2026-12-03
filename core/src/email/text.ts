// A message's text as the AI reads it (docs/decisions/v1-step5.md › 2): what the person sees. Its HTML when it has one,
// read as a browser shows it (html-text.ts), and never its plain part then: a plain part beside the HTML can say what
// the HTML never shows (step 5's review, E2). Invisible characters out of every kind of body: zero-width ones,
// direction marks, fillers, variation selectors and tag characters, which can carry words a person never sees.

import { visibleText } from "./html-text.ts";

/**
 * Code points a person never sees, by number (escapes typed into source have landed as the characters themselves):
 * the combining grapheme joiner, Hangul and Khmer fillers, Mongolian selectors, zero-width characters and direction
 * marks, invisible operators, the BOM, interlinear annotations, variation selectors (the emoji smuggling channel:
 * E1) and tag characters.
 */
const invisibleRanges: readonly (readonly [number, number])[] = [
  [0x034f, 0x034f], [0x115f, 0x1160], [0x17b4, 0x17b5], [0x180b, 0x180f], [0x200b, 0x200f], [0x202a, 0x202e],
  [0x2060, 0x2064], [0x2066, 0x206f], [0x3164, 0x3164], [0xfe00, 0xfe0f], [0xfeff, 0xfeff], [0xffa0, 0xffa0],
  [0xfff9, 0xfffb], [0xe0000, 0xe007f], [0xe0100, 0xe01ef],
];
const invisible = new RegExp(`[${invisibleRanges.map(([from, to]) => `\\u{${from.toString(16)}}-\\u{${to.toString(16)}}`).join("")}]`, "gu");

/** HTML as the words a person reads: hidden parts out, blocks as lines, links kept as "words (address)". */
export function htmlToReadableText(html: string): string {
  return tidy(visibleText(html));
}

/** Text as it's read: invisible characters out, spaces and blank lines folded. */
export function tidy(text: string): string {
  return text
    .replace(invisible, "")
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The most an opened message gives the AI, so one email can't fill a turn (v1-step5.md › 3). */
export const longestBody = 8_000;

/** What the AI is told of an email whose HTML shows no words: never its plain part, which the person doesn't see. */
export const noTextShown = "(This email shows no words: only pictures, or its text is hidden. Its plain-text version isn't read, since the person never sees it.)";

/** A message's text for the AI: its HTML read as above, else its plain part; cut at `longestBody` with a note. */
export function bodyText(parts: { readonly text?: string | null; readonly html?: string | false | null }): string {
  const hasHtml = typeof parts.html === "string" && parts.html.trim() !== "";
  const whole = hasHtml ? htmlToReadableText(parts.html as string) || noTextShown : parts.text?.trim() ? tidy(parts.text) : "";
  const characters = Array.from(whole);
  return characters.length <= longestBody ? whole : `${characters.slice(0, longestBody).join("")}\n[The rest of this email, ${(characters.length - longestBody).toLocaleString("en")} characters more, isn't shown.]`;
}
