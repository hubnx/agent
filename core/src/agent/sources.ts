// The pages a reply drew on from its web searches, listed under it as links (docs/decisions/v1-step2.md › 2c): OpenAI
// and Anthropic require cited results to be shown as clickable links, and every channel draws a Markdown link as one.
import type { WebSource } from "../models/index.ts";
import { markdownLink } from "../web/markdown-link.ts";

/** At most this many are listed: a long search can cite dozens. */
const listed = 8;

export function withSources(reply: string, sources: readonly WebSource[]): string {
  if (sources.length === 0) return reply;
  const lines = sources.slice(0, listed).map((source, index) => `${index + 1}. ${markdownLink(source.title, source.url)}`);
  return `${reply.trimEnd()}\n\nSources:\n${lines.join("\n")}`;
}
