// A reply's Markdown read once, for every channel to show in its own way (Telegram's HTML, the window's elements):
// code blocks, lists, inline code, bold, italics, headings (shown bold) and links; everything else is text. A link always
// shows its address, so a label can't hide where it goes (data carried out in an address the person taps: the
// Telegram review). Pure: the window's page imports it too.

export type Span =
  | { readonly kind: "text"; readonly text: string; readonly bold: boolean; readonly italic: boolean }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "link"; readonly label: string; readonly url: string };

/**
 * A text block keeps its line breaks, those around it included, so a channel that shows text (Telegram) puts the
 * blocks back together as they were written; a list's `start` is its first number (ordered) and `endsLine` says
 * whether a line break followed its last item.
 */
export type Block =
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "text"; readonly spans: readonly Span[] }
  | { readonly kind: "list"; readonly ordered: boolean; readonly start: number; readonly items: readonly (readonly Span[])[]; readonly endsLine: boolean };

// A list's line: "- item", "* item", "+ item", "1. item", "2) item"; an item's next line, indented, continues it.
const listItem = /^[ \t]{0,3}(?:([-*+])|(\d{1,3})[.)])[ \t]+(.*)$/;
const continuation = /^[ \t]{2,}\S/;

// Marks for what was found, from Unicode's private use area: taken out of the reply first, so no text can fake one.
const codeMark = "\uE001";
const linkMark = "\uE002";
const endMark = "\uE003";
const boldOn = "\uE004";
const boldOff = "\uE005";
const italicOn = "\uE006";
const italicOff = "\uE007";
const marks = /[\uE000-\uE00F]/g;

export function replyBlocks(markdown: string): Block[] {
  // Code blocks first: nothing inside them is formatting.
  return markdown.replace(marks, "").split(/```[^\n]*\n?/).flatMap((block, index): Block[] => {
    if (index % 2 === 1) return [{ kind: "code", text: block.replace(/\n$/, "") }];
    return block === "" ? [] : textAndLists(block);
  });
}

/** A stretch outside code blocks, as text blocks and the lists between them. */
function textAndLists(text: string): Block[] {
  const blocks: Block[] = [];
  let plain = "";
  let list: { ordered: boolean; start: number; items: string[]; endsLine: boolean } | null = null;
  const endList = () => {
    if (!list) return;
    blocks.push({ kind: "list", ordered: list.ordered, start: list.start, items: list.items.map(spansOf), endsLine: list.endsLine });
    list = null;
  };
  const endText = () => {
    if (plain !== "") blocks.push({ kind: "text", spans: spansOf(plain) });
    plain = "";
  };
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const bare = line.replace(/\n$/, "");
    const item = listItem.exec(bare);
    // A bullet and a number never share a list; a change of kind starts the next one.
    if (item && (!list || list.ordered === (item[2] !== undefined))) {
      endText();
      list ??= { ordered: item[2] !== undefined, start: Number(item[2] ?? 1), items: [], endsLine: false };
      list.items.push(item[3]!);
      list.endsLine = line.endsWith("\n");
    } else if (item) {
      endList();
      list = { ordered: item[2] !== undefined, start: Number(item[2] ?? 1), items: [item[3]!], endsLine: line.endsWith("\n") };
    } else if (list && continuation.test(bare)) {
      list.items[list.items.length - 1] += ` ${bare.trim()}`;
      list.endsLine = line.endsWith("\n");
    } else {
      endList();
      plain += line;
    }
  }
  endList();
  endText();
  return blocks;
}

function spansOf(text: string): Span[] {
  const codes: string[] = [];
  const links: { label: string; url: string }[] = [];
  const marked = text
    .replace(/`([^`\n]+)`/g, (_whole, code: string) => `${codeMark}${codes.push(code) - 1}${endMark}`)
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_whole, label: string, url: string) => `${linkMark}${links.push({ label, url }) - 1}${endMark}`)
    .replace(/\*\*([^*\n]+)\*\*/g, `${boldOn}$1${boldOff}`)
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, `$1${italicOn}$2${italicOff}`)
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, `$1${italicOn}$2${italicOff}`)
    .replace(/^#{1,6} +(.+)$/gm, `${boldOn}$1${boldOff}`);
  const spans: Span[] = [];
  let bold = 0;
  let italic = 0;
  let plain = "";
  const flush = () => {
    if (plain === "") return;
    const last = spans.at(-1);
    // Neighbors of one style are one span: Telegram gets one tag, not two.
    if (last?.kind === "text" && last.bold === bold > 0 && last.italic === italic > 0) spans[spans.length - 1] = { ...last, text: last.text + plain };
    else spans.push({ kind: "text", text: plain, bold: bold > 0, italic: italic > 0 });
    plain = "";
  };
  for (let at = 0; at < marked.length; at++) {
    const character = marked[at]!;
    if (character === codeMark || character === linkMark) {
      flush();
      const end = marked.indexOf(endMark, at);
      const index = Number(marked.slice(at + 1, end));
      spans.push(character === codeMark ? { kind: "code", text: codes[index]! } : { kind: "link", ...links[index]! });
      at = end;
    } else if (character === boldOn || character === boldOff || character === italicOn || character === italicOff) {
      flush();
      if (character === boldOn) bold++;
      else if (character === boldOff) bold--;
      else if (character === italicOn) italic++;
      else italic--;
    } else plain += character;
  }
  flush();
  return spans;
}
