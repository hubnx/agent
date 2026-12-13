// A reply as Discord shows it (docs/decisions/0.3-features.md › 3): the model's Markdown, read once by ../markdown.ts
// and drawn again in Discord's Markdown, with every word that isn't meant as formatting escaped, so an email's subject
// or a name can't bold, quote, link or mention anything. At most 2,000 characters a message, split on paragraph
// breaks (../split-reply.ts). A link always shows its address, so a label can't hide where it goes.

import { valueSpans } from "../card-values.ts";
import type { CardLine } from "../card-layout.ts";
import { replyBlocks, type Span } from "../markdown.ts";
import type { ReplyFormat } from "../split-reply.ts";

/** What a Discord message holds, in characters. */
export const longestMessage = 2_000;

// What Markdown reads anywhere in a line, and what only at its start (a heading, a quote, a list).
const everywhere = /[\\*_~`|<>[\]]/g;
const markAtLineStart = /^([ \t]*)([#+-])/gm;
const numberAtLineStart = /^([ \t]*\d+)\./gm;

/** Words shown as written: every mark Discord would read as formatting made plain by a backslash. */
export function plainMarkdown(text: string): string {
  return text.replace(everywhere, "\\$&").replace(markAtLineStart, "$1\\$2").replace(numberAtLineStart, "$1\\.");
}

/** The zero-width space, so a run of backticks in shown text can't end its own code block. */
const zeroWidthSpace = String.fromCodePoint(0x200b);

/** Text shown as it was written, in a code block: nothing in it is formatting, and nothing in it can close the block. */
export function codeBlock(text: string): string {
  return `\`\`\`\n${text.replaceAll("```", `\`\`${zeroWidthSpace}\``)}\n\`\`\``;
}

/** Inline code: fenced by more backticks than any run inside, and padded where it starts or ends with one. */
function inlineCode(text: string): string {
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longestRun + 1);
  return /^`|`$/.test(text) ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

/** Marks around the words of a span, never around the spaces at its ends: Discord shows `** x **` as stars. */
function marked(text: string, mark: string): string {
  const [, before = "", core = "", after = ""] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text) ?? [];
  return core === "" ? text : `${before}${mark}${core}${mark}${after}`;
}

function spanMarkdown(span: Span): string {
  if (span.kind === "code") return inlineCode(span.text);
  // The address between `<` and `>`: a link nobody asked Discord to fetch a preview of, and a label can't hide it.
  if (span.kind === "link") return `${plainMarkdown(span.label)} (<${span.url.replaceAll(">", "%3E").replaceAll("<", "%3C")}>)`;
  const text = plainMarkdown(span.text);
  const italic = span.italic ? marked(text, "*") : text;
  return span.bold ? marked(italic, "**") : italic;
}

/** A reply's Markdown (channels/markdown.ts) as Discord's. */
export function toDiscordMarkdown(markdown: string): string {
  return replyBlocks(markdown)
    .map((block) => {
      if (block.kind === "code") return codeBlock(block.text);
      if (block.kind === "text") return block.spans.map(spanMarkdown).join("");
      // A bullet or a number at each line's start, as people write them, so Discord never renumbers or indents a list.
      return `${block.items.map((item, index) => `${block.ordered ? `${block.start + index}.` : "•"} ${item.map(spanMarkdown).join("")}`).join("\n")}${block.endsLine ? "\n" : ""}`;
    })
    .join("");
}

/** What Discord holds and how it draws a reply: the shared splitter (../split-reply.ts) does the rest. */
export const discordReplyFormat: ReplyFormat = {
  render: toDiscordMarkdown,
  escape: plainMarkdown,
  limit: longestMessage,
  // Escaping can double a piece, and a message holds 2,000.
  longLinePiece: 900,
};

/** A card's line with its values in bold (channels/card-values.ts), everything else shown as written. */
function valuesMarkdown(text: string): string {
  return valueSpans(text).map((span) => (span.value ? marked(plainMarkdown(span.text), "**") : plainMarkdown(span.text))).join("");
}

/** A card's lines as Discord's Markdown, the same words as Telegram's card (channels/card-layout.ts). */
export function cardMarkdown(lines: readonly CardLine[]): string {
  return lines.map(lineMarkdown).join("\n\n");
}

function lineMarkdown(line: CardLine): string {
  switch (line.kind) {
    case "title":
      return marked(plainMarkdown(line.text), "**");
    case "values":
      return valuesMarkdown(line.text);
    case "plain":
      return plainMarkdown(line.text);
    case "warning":
      return `⚠ ${plainMarkdown(line.text)}`;
    case "code":
      return codeBlock(line.text);
    case "recipient":
      return `To: ${marked(plainMarkdown(line.address), "**")}`;
    case "item":
      return `${line.number}. ${marked(plainMarkdown(line.summary), "**")}${line.lead ? `\n${plainMarkdown(line.lead)}` : ""}${line.content ? `\n${codeBlock(line.content)}` : ""}${line.facts ? `\n${plainMarkdown(line.facts)}` : ""}`;
  }
}
