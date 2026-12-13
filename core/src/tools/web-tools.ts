// `web_fetch`: opens a web page whose address appeared in the conversation (the person's messages, a page or
// result already read), never one the model made up, as Anthropic's own web fetch does: a made-up address can
// carry the person's data out in itself (`?q=<private data>`) (docs/port/tools.md › 5). A page is outside
// content, so a send after reading one asks.

import type { SafeTool } from "../agent/guard.ts";
import { originKindWords } from "../safety/gate.ts";
import { addressProblem, fetchPage, linkWords, normalAddress, shortAddress } from "../web/fetch.ts";
import { textOfPage } from "../web/page-text.ts";

const shownCharacters = 60_000;
/** A page that lists its own addresses could lead the model on, one fetch a letter: at most this many a turn. */
const fetchesPerTurn = 20;

export function webTools(): SafeTool[] {
  const fetchTool: SafeTool = {
    spec: {
      name: "web_fetch",
      description: "Open a web page and read its text. Only addresses that appeared in this conversation (in the person's messages, or in pages and results already read) can be opened; to open another, ask the person to send it.",
      inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    },
    safety: {
      effect: "reads",
      perTurnLimit: fetchesPerTurn,
      onlyLooks: () => true,
      describe: (input, context) => {
        const url = urlOf(input);
        const problem = addressProblem(url);
        if (problem) throw new Error(problem);
        // Refused, not asked: the person can't judge what a made-up address carries, and can simply send it.
        if (!context.addressesSeen.has(normalAddress(url)!)) throw new Error("hubnx Agent only opens web addresses that appeared in this conversation; ask the person to send this one if it's wanted");
        return { summary: `Open ${shortAddress(url)}`, undoable: true };
      },
      // An address that came from an email, a file or a forwarded message, never from the person, opens only on a card (v1-step5.md › decision 2).
      asksWhen: (input, context) => {
        const url = urlOf(input);
        const origin = context.provenance?.linkOrigin(url) ?? null;
        // Where it goes and what it would hand over, in fixed words, before where it came from (decision 4).
        return origin === null ? null : { summary: `Open a link from ${originKindWords[origin.kind]}?`, content: url, facts: [`${linkWords(url)} · came from ${origin.named}`], object: `the link ${shortAddress(url)}`, undoable: true };
      },
      bringsOutsideContent: (input) => `the page ${shortAddress(urlOf(input))}`,
      // A page's links can be followed: they're the page's, which the model fetched from a seen address.
      providesAddresses: true,
    },
    async run(input, signal) {
      const url = urlOf(input);
      let page;
      try {
        page = await fetchPage(url, { signal });
      } catch (error) {
        return { output: `${shortAddress(url)} couldn't be opened: ${error instanceof Error ? error.message : "it failed"}.`, outcome: "failed" };
      }
      const html = /html|xml/i.test(page.contentType) || /^\s*</.test(page.text);
      const text = html ? textOfPage(page.text) : page.text;
      const shown = text.length > shownCharacters ? `${text.slice(0, shownCharacters)}\n[The page goes on; only the first ${shownCharacters.toLocaleString("en")} characters are shown.]` : text;
      // Its links are kept as addresses (text alone drops them), so a page's own links can be followed.
      const links = html ? linksOf(page.text, page.url).slice(0, 100) : [];
      return { output: `${page.url}\n\n${shown}${links.length > 0 ? `\n\nLinks on the page:\n${links.join("\n")}` : ""}`, outcome: "succeeded" };
    },
  };
  return [fetchTool];
}

function urlOf(input: unknown): string {
  const url = (input as { url?: unknown } | null)?.url;
  return typeof url === "string" ? url.trim() : "";
}

/** A page's links, as full web addresses. */
function linksOf(html: string, base: string): string[] {
  const found = new Set<string>();
  for (const match of html.matchAll(/<a\b[^<>]*\bhref\s*=\s*["']([^"'<>]+)["']/gi)) {
    try {
      const url = new URL(match[1]!.replaceAll("&amp;", "&"), base);
      if (url.protocol === "https:" || url.protocol === "http:") found.add(normalAddress(url.toString())!);
    } catch {
      // Not an address.
    }
  }
  return [...found];
}
