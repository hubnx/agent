// A reply as the window shows it, from the Markdown read once for every channel (core/src/channels/markdown.ts): a
// link shows its address and opens in the browser, marked ↗.
import { replyBlocks, type Span } from "@surehand/core/channels";
import { words } from "../shared/words.ts";
import { element } from "./dom.ts";

export function replyView(markdown: string, openLink: (url: string) => void): HTMLElement {
  const view = element("div", { className: "reply" });
  for (const block of replyBlocks(markdown)) {
    if (block.kind === "code") view.append(element("pre", {}, element("code", { textContent: block.text })));
    else if (block.kind === "list") {
      const items = block.items.map((item) => element("li", {}, ...item.map((span) => spanView(span, openLink))));
      view.append(block.ordered ? element("ol", { start: block.start }, ...items) : element("ul", {}, ...items));
    } else {
      // The line breaks a list or code block leaves at a paragraph's edges are the block's margins here.
      const spans = trimmedEdges(block.spans);
      if (spans.length > 0) view.append(element("p", {}, ...spans.map((span) => spanView(span, openLink))));
    }
  }
  return view;
}

/** Spans without the line breaks at their start and end. */
function trimmedEdges(spans: readonly Span[]): Span[] {
  const trimmed = spans.map((span) => ({ ...span }));
  const first = trimmed[0];
  if (first?.kind === "text") trimmed[0] = { ...first, text: first.text.replace(/^\n+/, "") };
  const last = trimmed.at(-1);
  if (last?.kind === "text") trimmed[trimmed.length - 1] = { ...last, text: last.text.replace(/\n+$/, "") };
  return trimmed.filter((span) => span.kind !== "text" || span.text !== "");
}

function spanView(span: Span, openLink: (url: string) => void): Node {
  if (span.kind === "code") return element("code", { textContent: span.text });
  if (span.kind === "link") {
    const link = element("a", { href: span.url, textContent: `${span.url} ↗`, attributes: { "aria-label": words.window.linkSpoken(span.url) } });
    link.addEventListener("click", (event) => {
      event.preventDefault();
      openLink(span.url);
    });
    const shown = document.createDocumentFragment();
    shown.append(`${span.label} (`, link, ")");
    return shown;
  }
  let node: Node = document.createTextNode(span.text);
  if (span.italic) node = element("em", {}, node);
  if (span.bold) node = element("strong", {}, node);
  return node;
}
