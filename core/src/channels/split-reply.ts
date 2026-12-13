// A reply as messages a chat service takes (docs/port/telegram.md › 6), the same for every channel: paragraphs gathered
// while each message stays within the service's limit once drawn in the channel's own format; a paragraph too long on
// its own goes by its lines, then in pieces. Each message is drawn from its own Markdown, so a tag or a code fence
// never spans two messages. What differs per channel is `ReplyFormat`.

export type ReplyFormat = {
  /** The model's Markdown as the channel draws it (Telegram's HTML, Discord's Markdown). */
  readonly render: (markdown: string) => string;
  /** Text shown as itself, nothing formatted in it. */
  readonly escape: (text: string) => string;
  /** The most characters one message holds, once drawn. */
  readonly limit: number;
  /** A single line too long for a message is cut into pieces of this many characters, shown escaped. */
  readonly longLinePiece: number;
};

/** `rich`: the message as the channel draws it; `plain`: the Markdown it was drawn from, for a channel that falls back to it. */
export type ReplyPart = { readonly rich: string; readonly plain: string };

/** Room kept under the limit when a line is added to a message's end, so a receipt's one line never tips it over. */
const roomForATail = 96;

export function splitReply(markdown: string, format: ReplyFormat): ReplyPart[] {
  const pieces: string[] = [];
  const fits = (text: string) => format.render(text).length <= format.limit;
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
    for (let at = 0; at < characters.length; at += format.longLinePiece) pieces.push(characters.slice(at, at + format.longLinePiece).join(""));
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
  return pieces.filter((piece) => piece.trim() !== "").map((piece) => ({ rich: fits(piece) ? format.render(piece) : format.escape(piece), plain: piece }));
}

/**
 * A reply and the line that goes under it (a receipt, v1-screens.md › Step 3), as messages: the line shown as itself,
 * never read as Markdown (a name like `_draft_.md` stays whole), on the last message when it fits, else a message of
 * its own.
 */
export function replyWithTail(markdown: string, tail: string | undefined, format: ReplyFormat): ReplyPart[] {
  const parts = splitReply(markdown, format);
  if (!tail) return parts;
  const last = parts.at(-1);
  const shown = format.escape(tail);
  if (last && last.rich.length + shown.length + 2 <= format.limit - roomForATail) parts[parts.length - 1] = { rich: `${last.rich}\n\n${shown}`, plain: `${last.plain}\n\n${tail}` };
  else parts.push({ rich: shown, plain: tail });
  return parts;
}
