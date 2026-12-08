// A reply as Telegram shows it (docs/port/telegram.md › 6): the model's Markdown (read by ../markdown.ts) made into
// Telegram's HTML, with everything else escaped (`<`, `>`, `&` are all HTML needs), and split into messages of at
// most 4,096 characters on paragraph breaks, never inside a tag. Telegram refusing the HTML is answered by the plain
// text (channel.ts).

import { valueSpans } from "../card-values.ts";
import { replyBlocks, type Span } from "../markdown.ts";

export const longestMessage = 4_096;

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** A reply's Markdown (channels/markdown.ts) as Telegram's HTML. */
export function toTelegramHtml(markdown: string): string {
  return replyBlocks(markdown)
    .map((block) => {
      if (block.kind === "code") return `<pre>${escape(block.text)}</pre>`;
      if (block.kind === "text") return block.spans.map(spanHtml).join("");
      // Telegram has no list markup: a bullet or a number at each line's start, as people write them.
      return `${block.items.map((item, index) => `${block.ordered ? `${block.start + index}.` : "•"} ${item.map(spanHtml).join("")}`).join("\n")}${block.endsLine ? "\n" : ""}`;
    })
    .join("");
}

function spanHtml(span: Span): string {
  if (span.kind === "code") return `<code>${escape(span.text)}</code>`;
  if (span.kind === "link") return escape(`${span.label} (${span.url})`);
  const text = escape(span.text);
  const italic = span.italic ? `<i>${text}</i>` : text;
  return span.bold ? `<b>${italic}</b>` : italic;
}

/**
 * The reply as messages: paragraphs gathered while each message's HTML stays within the limit; a paragraph too
 * long on its own goes by its lines, then in pieces. Each message is formatted from its own Markdown, so a tag
 * never spans two messages.
 */
export function splitReply(markdown: string): { readonly html: string; readonly plain: string }[] {
  const pieces: string[] = [];
  const fits = (text: string) => toTelegramHtml(text).length <= longestMessage;
  const pushSplit = (text: string) => {
    if (fits(text)) {
      pieces.push(text);
      return;
    }
    const lines = text.split("\n");
    if (lines.length > 1) {
      let current = "";
      for (const line of lines) {
        const next = current === "" ? line : `${current}\n${line}`;
        if (fits(next)) current = next;
        else {
          if (current !== "") pushSplit(current);
          current = line;
        }
      }
      if (current !== "") pushSplit(current);
      return;
    }
    // One long line: cut into pieces that fit, shown as plain text so no tag is cut, and cut between characters
    // (never through an emoji's two halves).
    const characters = Array.from(text);
    for (let at = 0; at < characters.length; at += 3_000) pieces.push(characters.slice(at, at + 3_000).join(""));
  };
  let current = "";
  // Paragraphs, with a code block kept as one (a blank line inside it isn't a paragraph break); a block too long for
  // one message is cut by its lines, each piece fenced again.
  const paragraphs: string[] = [];
  for (const [index, chunk] of markdown.split(/(```[^\n]*\n[\s\S]*?\n```)/).entries()) {
    if (index % 2 === 1) {
      if (fits(chunk)) paragraphs.push(chunk);
      else {
        const body = chunk.replace(/^```[^\n]*\n/, "").replace(/\n```$/, "").split("\n");
        let piece: string[] = [];
        for (const line of body) {
          if (!fits(`\`\`\`\n${[...piece, line].join("\n")}\n\`\`\``) && piece.length > 0) {
            paragraphs.push(`\`\`\`\n${piece.join("\n")}\n\`\`\``);
            piece = [];
          }
          piece.push(line);
        }
        if (piece.length > 0) paragraphs.push(`\`\`\`\n${piece.join("\n")}\n\`\`\``);
      }
    } else paragraphs.push(...chunk.split(/\n{2,}/).filter((paragraph) => paragraph.trim() !== ""));
  }
  for (const paragraph of paragraphs) {
    const next = current === "" ? paragraph : `${current}\n\n${paragraph}`;
    if (fits(next)) current = next;
    else {
      if (current !== "") pushSplit(current);
      current = paragraph;
    }
  }
  if (current !== "") pushSplit(current);
  return pieces.filter((piece) => piece.trim() !== "").map((piece) => ({ html: fits(piece) ? toTelegramHtml(piece) : escape(piece), plain: piece }));
}

/** Plain text for a card or a notice: escaped, nothing formatted. */
export function plainHtml(text: string): string {
  return escape(text);
}

/** A card's line with its values in bold (channels/card-values.ts), everything escaped. */
export function valuesHtml(text: string): string {
  return valueSpans(text).map((span) => (span.value ? `<b>${escape(span.text)}</b>` : escape(span.text))).join("");
}
