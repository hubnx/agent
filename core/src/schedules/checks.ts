// A schedule's check: code that decides whether there's work, so the model is called only when there is
// (docs/port/schedules.md). Each check gets what it saved last time and returns what to save now. A check
// that throws or runs past its time is a failure, never "nothing new": OpenClaw's own docs warn that "a
// watcher that goes quiet when its check fails … looks healthy while broken".
//
// Scripts written by the person or the model come through this same list once step 7's sandbox exists.

import { createHash } from "node:crypto";
import { fetchPage, shortAddress } from "../web/fetch.ts";
import { decodeEntities, elements, textOfPage } from "../web/page-text.ts";
import { markdownLink } from "../web/markdown-link.ts";

export type CheckSpec =
  /** The time alone is the reason: a reminder, a morning briefing. */
  | { readonly kind: "always" }
  | { readonly kind: "page_changed"; readonly url: string }
  | { readonly kind: "feed_new_items"; readonly url: string };

/** What a check keeps between runs: plain JSON, small (a few kilobytes at most). */
export type CheckState = { readonly [key: string]: string | number | readonly string[] } | null;

export type CheckResult =
  | { readonly kind: "nothing_new"; readonly state: CheckState }
  /** The first look at a page or feed: what's there now is remembered, and nothing is reported. */
  | { readonly kind: "first_look"; readonly state: CheckState; readonly summary: string }
  | {
      readonly kind: "found";
      /** What was found, for the model or the person; null for "always". */
      readonly finding: string | null;
      /** Where the finding came from when it's outside content (a page, a feed): the run then counts as having read it. */
      readonly outsideContent: string | null;
      readonly state: CheckState;
    };

export const checkTimeLimitMs = 30_000;
/** Lines of a page remembered, as short fingerprints: enough to tell new lines from old in any real page. */
const keptPageLines = 5_000;

export async function runCheck(spec: CheckSpec, saved: CheckState, signal: AbortSignal, options: { readonly allowAddress?: (address: string) => boolean } = {}): Promise<CheckResult> {
  const timed = AbortSignal.any([signal, AbortSignal.timeout(checkTimeLimitMs)]);
  // The one safe fetch (web/fetch.ts): never this computer or the local network, as for the web tool.
  const fetchText = async (url: string, accept?: string) => (await fetchPage(url, { signal: timed, ...(accept ? { accept } : {}), ...(options.allowAddress ? { allowAddress: options.allowAddress } : {}) })).text;
  switch (spec.kind) {
    case "always":
      return { kind: "found", finding: null, outsideContent: null, state: null };
    case "page_changed":
      return pageChanged(spec.url, saved, fetchText);
    case "feed_new_items":
      return feedNewItems(spec.url, saved, fetchText);
  }
}

type FetchText = (url: string, accept?: string) => Promise<string>;

/** The check in plain words, for the sentence the person approves. */
export function describeCheck(spec: CheckSpec): string {
  switch (spec.kind) {
    case "always":
      return "";
    case "page_changed":
      return `check ${shortUrl(spec.url)} and, when it has changed,`;
    case "feed_new_items":
      return `check ${shortUrl(spec.url)} and, when there's something new,`;
  }
}

/** The check the model or the person gave, or what's wrong with it. */
export function parseCheck(input: unknown): CheckSpec | string {
  const given = (typeof input === "object" && input !== null ? input : { kind: "always" }) as Record<string, unknown>;
  switch (given["kind"] ?? "always") {
    case "always":
      return { kind: "always" };
    case "page_changed":
    case "feed_new_items": {
      const url = webAddress(given["url"]);
      return url === null ? "A page or feed check needs a full web address (https://…)." : { kind: given["kind"] as "page_changed" | "feed_new_items", url };
    }
    default:
      return 'The check\'s kind is "always", "page_changed" or "feed_new_items".';
  }
}

function webAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

const shortUrl = shortAddress;

const fingerprint = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

async function pageChanged(url: string, saved: CheckState, fetchText: FetchText): Promise<CheckResult> {
  const lines = textOfPage(await fetchText(url)).split("\n");
  // Fingerprints, not the text: the state is saved at each change, and a page's text is up to 2 MB.
  const prints = lines.slice(0, keptPageLines).map(fingerprint);
  const state = { hash: fingerprint(prints.join()), lines: prints };
  if (saved === null || typeof saved["hash"] !== "string") return { kind: "first_look", state, summary: `Saved how ${shortUrl(url)} reads now.` };
  if (saved["hash"] === state.hash) return { kind: "nothing_new", state: saved };
  const before = new Set(Array.isArray(saved["lines"]) ? (saved["lines"] as readonly string[]) : []);
  const added = lines.filter((line, index) => index < keptPageLines && !before.has(prints[index]!));
  const finding = added.length > 0 ? `${shortUrl(url)} changed. New or changed lines:\n${added.slice(0, 40).join("\n")}` : `${shortUrl(url)} changed: lines were removed.`;
  return { kind: "found", finding, outsideContent: `the page ${shortUrl(url)}`, state };
}

async function feedNewItems(url: string, saved: CheckState, fetchText: FetchText): Promise<CheckResult> {
  const xml = await fetchText(url, "application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.5");
  // A login or robot-check page sent with "200 OK" isn't a feed with nothing new: it's a broken check.
  if (!/<(rss|feed|rdf:RDF)\b/i.test(xml.slice(0, 4_000))) throw new Error(`${shortUrl(url)} didn't send a feed (perhaps it now needs signing in, or the address changed)`);
  const items = feedItems(xml);
  // Every item the feed lists now: one it still lists is never new again, however long the feed.
  const ids = [...new Set(items.map((item) => fingerprint(item.id)))];
  const state = { seen: ids };
  if (saved === null || !Array.isArray(saved["seen"])) return { kind: "first_look", state, summary: `${shortUrl(url)} has ${items.length} items now; only newer ones will be reported.` };
  const seen = new Set(saved["seen"] as readonly string[]);
  const fresh = items.filter((item) => !seen.has(fingerprint(item.id)));
  if (fresh.length === 0) return { kind: "nothing_new", state: ids.length === seen.size ? saved : state };
  // Each item as the feed has it, its title a link (v1-step2.md › 2c: a feed's headlines are shown, never summarized).
  const finding = `${fresh.length === 1 ? "1 new item" : `${fresh.length} new items`} in ${shortUrl(url)}:\n${fresh
    .slice(0, 20)
    .map((item) => `- ${item.link ? markdownLink(item.title, item.link) : item.title}`)
    .join("\n")}`;
  return { kind: "found", finding, outsideContent: `the feed ${shortUrl(url)}`, state };
}

type FeedItem = { readonly id: string; readonly title: string; readonly link: string | null };


/** RSS and Atom items, newest first as feeds list them. A pattern reader, not a full XML parser (roadmap › Debt). */
export function feedItems(xml: string): FeedItem[] {
  const lower = xml.toLowerCase();
  const blocks = [...elements(xml, lower, "item"), ...elements(xml, lower, "entry")];
  return blocks.map((block) => {
    const blockLower = block.toLowerCase();
    const field = (name: string) => {
      const inner = elements(block, blockLower, name)[0];
      return inner === undefined ? null : decodeEntities(inner.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1")).replace(/<[^<>]*>/g, "").trim();
    };
    const atomLink = /<link\b[^<>]*\bhref=["']([^"'<>]+)["']/i.exec(block)?.[1] ?? null;
    const link = field("link") || (atomLink ? decodeEntities(atomLink) : null);
    const title = field("title") || "(untitled)";
    return { id: field("guid") || field("id") || link || title, title, link };
  });
}
