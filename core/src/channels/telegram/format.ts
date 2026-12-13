// A reply as Telegram shows it (docs/port/telegram.md › 6): the model's Markdown (read by ../markdown.ts) made into
// Telegram's HTML, with everything else escaped (`<`, `>`, `&` are all HTML needs), and split into messages of at
// most 4,096 characters on paragraph breaks, never inside a tag. Telegram refusing the HTML is answered by the plain
// text (channel.ts).

import { valueSpans } from "../card-values.ts";
import { replyBlocks, type Span } from "../markdown.ts";
import { replyWithTail as withTail, splitReply as splitMarkdown, type ReplyFormat } from "../split-reply.ts";

const longestMessage = 4_096;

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

/** What Telegram holds and how it draws a reply: the shared splitter (../split-reply.ts) does the rest. */
export const telegramReplyFormat: ReplyFormat = { render: toTelegramHtml, escape, limit: longestMessage, longLinePiece: 3_000 };

/** The reply as messages of at most 4,096 characters: `html` for Telegram, `plain` for when it refuses the HTML. */
export function splitReply(markdown: string): { readonly html: string; readonly plain: string }[] {
  return splitMarkdown(markdown, telegramReplyFormat).map(({ rich, plain }) => ({ html: rich, plain }));
}

/** The reply with the line that goes under it (a receipt), as messages (channels/split-reply.ts). */
export function replyWithTail(markdown: string, tail: string | undefined): { readonly html: string; readonly plain: string }[] {
  return withTail(markdown, tail, telegramReplyFormat).map(({ rich, plain }) => ({ html: rich, plain }));
}

/** Plain text for a card or a notice: escaped, nothing formatted. */
export function plainHtml(text: string): string {
  return escape(text);
}

/** A card's line with its values in bold (channels/card-values.ts), everything escaped. */
export function valuesHtml(text: string): string {
  return valueSpans(text).map((span) => (span.value ? `<b>${escape(span.text)}</b>` : escape(span.text))).join("");
}
