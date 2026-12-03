// A reply's Markdown, read once for every channel (channels/markdown.ts).
import { describe, expect, it } from "vitest";
import { replyBlocks } from "./markdown.ts";
import { toTelegramHtml } from "./telegram/format.ts";

describe("a reply's Markdown", () => {
  it("reads code blocks, inline code, bold, italics, headings and links; the rest is text", () => {
    expect(replyBlocks("# Plan\nSee **this** and *that*, `x < y`:\n```sh\nls -l\n```\nDone.")).toEqual([
      {
        kind: "text",
        spans: [
          { kind: "text", text: "Plan", bold: true, italic: false },
          { kind: "text", text: "\nSee ", bold: false, italic: false },
          { kind: "text", text: "this", bold: true, italic: false },
          { kind: "text", text: " and ", bold: false, italic: false },
          { kind: "text", text: "that", bold: false, italic: true },
          { kind: "text", text: ", ", bold: false, italic: false },
          { kind: "code", text: "x < y" },
          { kind: "text", text: ":\n", bold: false, italic: false },
        ],
      },
      { kind: "code", text: "ls -l" },
      { kind: "text", spans: [{ kind: "text", text: "Done.", bold: false, italic: false }] },
    ]);
  });

  it("keeps a link's address, so a label can't hide where it goes", () => {
    expect(replyBlocks("[bank statement](https://evil.example/?q=card)")).toEqual([{ kind: "text", spans: [{ kind: "link", label: "bank statement", url: "https://evil.example/?q=card" }] }]);
  });

  it("reads bulleted and numbered lists, an indented line continuing an item, the text around them kept as written", () => {
    const blocks = replyBlocks("Three ideas:\n- Remind you of things\n- Watch a page\n  for changes\n\n1. First\n2. **Second**\nDone.");
    expect(blocks.map((block) => block.kind)).toEqual(["text", "list", "text", "list", "text"]);
    expect(blocks[1]).toEqual({ kind: "list", ordered: false, start: 1, endsLine: true, items: [[{ kind: "text", text: "Remind you of things", bold: false, italic: false }], [{ kind: "text", text: "Watch a page for changes", bold: false, italic: false }]] });
    expect(blocks[3]).toMatchObject({ kind: "list", ordered: true, start: 1, items: [[{ text: "First" }], [{ text: "Second", bold: true }]] });
  });

  it("draws a list on Telegram as bullets or numbers at each line's start", () => {
    expect(toTelegramHtml("Ideas:\n- one\n- **two**\nThat's all.")).toBe("Ideas:\n• one\n• <b>two</b>\nThat's all.");
    expect(toTelegramHtml("3. third\n4. fourth")).toBe("3. third\n4. fourth");
  });

  it("can't be fooled by the marks it uses inside", () => {
    const fake = `${String.fromCodePoint(0xe002)}0${String.fromCodePoint(0xe003)} and ${String.fromCodePoint(0xe004)}not bold`;
    expect(replyBlocks(fake)).toEqual([{ kind: "text", spans: [{ kind: "text", text: "0 and not bold", bold: false, italic: false }] }]);
  });
});
