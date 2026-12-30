// Fetching a web page for a tool or a schedule's check, the one way hubnx Agent reaches the web (docs/port/tools.md
// › 5). Web addresses only; a name that leads to a private or local address (the person's router, this
// computer) is refused, whichever of its addresses does; the address checked is the one connected to, so a
// name can't be switched to a private address in between (DNS rebinding); every redirect is checked again.
// OpenClaw's 37 advisories on fetches were mostly call sites that skipped its guard, and gaps in its IPv6
// ranges: here there's one call site, and IPv6 addresses that carry an IPv4 one are judged by it.

import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { pipeline, PassThrough, type Readable } from "node:stream";
import { quotedWords } from "../safety/quoted-words.ts";

export type FetchedPage = { readonly url: string; readonly status: number; readonly contentType: string; readonly text: string };

const largestBytes = 2_000_000;
const timeLimitMs = 30_000;
const mostRedirects = 5;

/** Ranges no tool may reach: this computer, the person's network, and addresses that aren't really on the internet. */
const privateRanges = (() => {
  const list = new BlockList();
  for (const [network, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) list.addSubnet(network, prefix, "ipv4");
  for (const [network, prefix] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8], ["2001:db8::", 32], ["100::", 64], ["2001::", 32]] as const) list.addSubnet(network, prefix, "ipv6");
  return list;
})();

/** The IPv4 address an IPv6 one carries (mapped, NAT64, 6to4), which is what it really reaches. */
function carriedIPv4(address: string): string | null {
  const lower = address.toLowerCase();
  const mapped = /^(?:0*:)*:?(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(lower) ?? /^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return mapped[1]!;
  const groups = expandIPv6(lower);
  if (!groups) return null;
  const toV4 = (high: number, low: number) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  if (groups.slice(0, 5).every((group) => group === 0) && (groups[5] === 0xffff || groups[5] === 0)) return groups[5] === 0 && groups[6] === 0 ? null : toV4(groups[6]!, groups[7]!);
  // IPv4-translated (::ffff:0:a.b.c.d).
  if (groups.slice(0, 4).every((group) => group === 0) && groups[4] === 0xffff && groups[5] === 0) return toV4(groups[6]!, groups[7]!);
  if (groups[0] === 0x64 && groups[1] === 0xff9b) return toV4(groups[6]!, groups[7]!);
  if (groups[0] === 0x2002) return toV4(groups[1]!, groups[2]!);
  return null;
}

function expandIPv6(address: string): number[] | null {
  if (address.includes(".")) return null;
  const [head, tail] = address.split("::") as [string, string | undefined];
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  const missing = 8 - left.length - right.length;
  if (tail === undefined ? left.length !== 8 : missing < 0) return null;
  const groups = [...left, ...Array<string>(tail === undefined ? 0 : missing).fill("0"), ...right].map((group) => Number.parseInt(group, 16));
  return groups.length === 8 && groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? groups : null;
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return privateRanges.check(address, "ipv4");
  if (family === 6) {
    const v4 = carriedIPv4(address);
    return v4 !== null ? privateRanges.check(v4, "ipv4") : privateRanges.check(address, "ipv6");
  }
  return true;
}

/** Why an address can't be fetched, in plain words; null when it can. */
export function addressProblem(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "that isn't a web address";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "only web pages (http and https) can be opened";
  if (parsed.username || parsed.password) return "a web address with a name or password in it isn't opened";
  return null;
}

/** A page or feed: at most 2 MB and 30 s, private addresses refused, redirects followed and checked again. */
export async function fetchPage(
  url: string,
  options: {
    readonly signal: AbortSignal;
    readonly accept?: string;
    readonly largestBytes?: number;
    /** Which addresses may be reached: public ones only, unless the person allows one of their own (a router). */
    readonly allowAddress?: (address: string) => boolean;
  },
): Promise<FetchedPage> {
  const allowAddress = options.allowAddress ?? ((address: string) => !isPrivateAddress(address));
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(timeLimitMs)]);
  let current = url;
  for (let redirects = 0; ; redirects++) {
    const problem = addressProblem(current);
    if (problem) throw new Error(`${shortAddress(current)}: ${problem}`);
    const target = new URL(current);
    const pinned = await withSignal(safeAddress(target.hostname.replace(/^\[|\]$/g, ""), allowAddress), signal);
    const response = await request(target, pinned, options.accept ?? "text/html, application/xhtml+xml, application/xml, text/plain, */*;q=0.5", signal);
    const location = response.headers["location"];
    if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400 && typeof location === "string") {
      response.resume();
      if (redirects >= mostRedirects) throw new Error(`${shortAddress(url)} sent hubnx Agent round more than ${mostRedirects} redirects`);
      current = new URL(location, current).toString();
      continue;
    }
    const status = response.statusCode ?? 0;
    if (status < 200 || status >= 300) {
      response.resume();
      throw new Error(`${shortAddress(current)} ${answerWords(status)}`);
    }
    const text = await readBody(response, options.largestBytes ?? largestBytes, current);
    // Its address without a fragment, which no site is sent: an address in one is the caller's own words, not the page's.
    return { url: normalAddress(current)!, status, contentType: String(response.headers["content-type"] ?? ""), text };
  }
}

/** The host's address, checked: every address it has must be public, and the first is the one used. */
async function safeAddress(host: string, allowAddress: (address: string) => boolean): Promise<{ address: string; family: 4 | 6 }> {
  if (isIP(host)) {
    if (!allowAddress(host)) throw new Error(`${host} is on this computer or the local network, which hubnx Agent doesn't open`);
    return { address: host, family: isIP(host) as 4 | 6 };
  }
  let found: { address: string; family: number }[];
  try {
    found = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`hubnx Agent couldn't find ${host} (check the address, or the internet connection)`);
  }
  if (found.length === 0) throw new Error(`hubnx Agent couldn't find ${host}`);
  if (found.some((entry) => !allowAddress(entry.address))) throw new Error(`${host} leads to this computer or the local network, which hubnx Agent doesn't open`);
  return { address: found[0]!.address, family: found[0]!.family as 4 | 6 };
}

function request(target: URL, pinned: { address: string; family: 4 | 6 }, accept: string, signal: AbortSignal): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const client = target.protocol === "https:" ? https : http;
    const outgoing = client.request(
      target,
      {
        method: "GET",
        signal,
        // Its own agent: never the shared one, which a proxy setting in the environment would send through a
        // proxy that looks the name up again itself (the tools review).
        agent: new client.Agent({ keepAlive: false }),
        headers: { "user-agent": "hubnx Agent (a personal agent)", accept, "accept-encoding": "gzip, deflate, br" },
        // The checked address, never a second lookup: the certificate is still checked against the name.
        lookup: ((_host: string, lookupOptions: { all?: boolean }, callback: (...args: unknown[]) => void) =>
          lookupOptions?.all ? callback(null, [pinned]) : callback(null, pinned.address, pinned.family)) as never,
      },
      resolve,
    );
    outgoing.on("error", reject);
    outgoing.end();
  });
}

/** A promise that gives up when the signal does (a name lookup takes no signal of its own). */
function withSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function readBody(response: http.IncomingMessage, limit: number, url: string): Promise<string> {
  const encoding = String(response.headers["content-encoding"] ?? "").toLowerCase();
  const unpack = encoding === "gzip" ? createGunzip() : encoding === "deflate" ? createInflate() : encoding === "br" ? createBrotliDecompress() : new PassThrough();
  // Joined with pipeline, so the request's abort (time limit, stop) ends the unpacking too: with pipe, a
  // compressed answer that stalled waited for ever (the tools review).
  const stream: Readable = pipeline(response, unpack, () => undefined);
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      size += chunk.byteLength;
      // Counted after unpacking, so a small compressed answer can't unpack to gigabytes.
      if (size > limit) throw new Error(`${shortAddress(url)} is larger than ${limit / 1_000_000} MB`);
      chunks.push(chunk);
    }
  } finally {
    response.destroy();
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** A web answer that isn't the page, in plain words: never a bare number. */
export function answerWords(status: number): string {
  if (status === 401 || status === 403) return "refused hubnx Agent (it may need signing in)";
  if (status === 404) return "isn't there (not found)";
  if (status === 410) return "is gone for good";
  if (status === 429) return "asked hubnx Agent to check less often";
  if (status >= 500) return "is having trouble";
  return "refused the request";
}

/**
 * What a person needs from a long address, in fixed words (v1-step5.md › decision 4): where it goes, and what it would
 * hand over when it carries a query or more path than a plain page, each cut to a line (never a fragment, which no site
 * is sent). That's what an exfiltration link hides: "Goes to evil.example · sends “d=sam”".
 */
export function linkWords(url: string): string {
  const parsed = URL.parse(url);
  if (!parsed) return `Goes to ${Array.from(url).slice(0, 60).join("")}`;
  // A plain page's path is a word or two; one that's long, numbered or encoded can be carrying data.
  const steps = parsed.pathname.split("/").filter(Boolean);
  const plain = steps.length <= 2 && steps.every((step) => /^[a-z._-]{1,24}$/i.test(step));
  // Cut apart, so a long path never hides the query after it.
  const sent = [plain ? "" : readable(parsed.pathname), readable(parsed.search.slice(1).replace(/\+/g, " "))].filter((part) => part !== "").join("?");
  return `Goes to ${parsed.host.replace(/^www\./, "")}${sent === "" ? "" : ` · sends ${quotedWords(sent)}`}`;
}

/** A part of an address with its percent-encoding undone, cut to a line. */
function readable(part: string): string {
  let shown = part;
  try {
    shown = decodeURIComponent(part);
  } catch {
    // Not valid percent-encoding: shown as it is.
  }
  // A line break, or a mark that turns the writing round, would change how the card reads.
  const characters = Array.from(shown.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " "));
  return characters.length > 60 ? `${characters.slice(0, 59).join("")}…` : characters.join("");
}

export function shortAddress(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host.replace(/^www\./, "")}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return url.slice(0, 80);
  }
}

const opens: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{", "）": "（", "］": "［", "〉": "〈", "》": "《", "」": "「", "』": "『", "】": "【", "〕": "〔" };
const brackets = new Set(Object.entries(opens).flat());
/** What ends a sentence or a quotation, or parts a list. */
const stops = new Set(".,;:!?'*|‘’…–—“”„‟«»‹›，、：；！？。．｡");
/** What a reader may end an address at, though it can hold them: quotes, brackets, what parts a list, any mark outside ASCII. */
const endsAt = /['*|,;!()[\]{}\\^]|[^\x00-\x7f]/;
/** Where the next of several begins, with only such a mark between them. */
const onEnd = /(?<=['*|,;!()[\]{}\\^]|(?![\x00-\x7f])[^\p{L}\p{M}\p{N}])(?=https?:\/\/)/iu;
/**
 * Scripts written with no space between words, and Korean, whose particles have none before them: an address can end
 * before or after any letter (`…/wiki/ドラゴンボールZを要約して`, `…/wiki/서울을`).
 */
const unspaced = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}]/gu;
/** How much of one address is looked at for its ends, how many are tried, and what all of a text's may come to, in characters: a text made to be slow isn't. */
const mostLookedAt = 4_000;
const mostEnds = 200;
const mostTried = 1_000_000;

/**
 * The web addresses in a text, as `new URL` writes them, each one every way it can be read: what stands right after it,
 * with no space, can be its end or its own (a typeset quote, `。`, `|`, a dash, a letter of another script, in Chinese,
 * Korean or Thai any letter, the next address). A reading too many opens nothing new: whoever wrote the text could have written that address, the model's own
 * words are never read here (guard.ts), and what an email showed asks however it's read.
 */
export function addressesIn(text: string): string[] {
  return [...new Set(linksIn(text).flat())];
}

/** The same, one address at a time, its likeliest reading first; several written on end are read as one too. */
export function linksIn(text: string): string[][] {
  const links: string[][] = [];
  const budget = { left: mostTried };
  const read = (written: string, end = -1) => {
    const ways = readings(written, end, budget);
    if (ways.length > 0) links.push(ways);
  };
  for (const [written] of text.matchAll(/https?:\/\/[^\s<>"`]+/gi)) {
    // As it looks, too: a mail program puts marks no one sees in a long address, so it wraps.
    for (const run of new Set([written, written.replace(/\p{Default_Ignorable_Code_Point}+/gu, "")])) {
      const several = run.split(onEnd);
      for (const one of several) {
        read(one);
        // One inside another's path or query: an archive's, or a redirect's, which the outer one's next part may end.
        const inside = one.split(/(?=https?:\/\/)/i);
        if (inside.length > 1) for (const [index, each] of inside.entries()) read(each, index > 0 ? each.indexOf("&") : -1);
      }
      if (several.length > 1) read(run);
    }
  }
  return links;
}

/** Every way to read one: as far as it's written, to `known`, and to anywhere in a stretch of marks or letters a reader may end it at. */
function readings(written: string, known: number, budget: { left: number }): string[] {
  const ends = new Set([withoutTrailing(written).length, written.length]);
  const add = (end: number) => {
    if (end < 0 || ends.has(end) || ends.size >= mostEnds || budget.left <= 0) return;
    ends.add(end);
    budget.left -= end;
  };
  add(known);
  const near = written.slice(0, mostLookedAt);
  const otherScript = near.search(/[^\x00-\x7f]/);
  add(otherScript);
  for (const { index, 0: marks } of near.matchAll(/[^\p{L}\p{M}\p{N}]+/gu)) {
    const after = index + marks.length;
    if (after !== near.length && after !== otherScript && !endsAt.test(marks)) continue;
    for (let end = index; end <= after; end++) add(end);
  }
  for (const { index, 0: letter } of near.matchAll(unspaced)) for (const end of [index, index + letter.length]) add(end);
  return [...new Set([...ends].flatMap((end) => normalAddress(written.slice(0, end)) ?? []))];
}

/** An address without the punctuation after it, or a closing bracket it never opened. */
function withoutTrailing(address: string): string {
  // Brackets are counted once, then taken off from the end: counted again at each step, an address followed by 60,000
  // closing brackets, which any page or email can hold, took 55 s.
  const counts = new Map<string, number>();
  for (const character of address) if (brackets.has(character)) counts.set(character, (counts.get(character) ?? 0) + 1);
  let end = address.length;
  while (end > 0) {
    const last = address[end - 1]!;
    const opener = opens[last];
    if (opener !== undefined && (counts.get(opener) ?? 0) < (counts.get(last) ?? 0)) counts.set(last, counts.get(last)! - 1);
    else if (!stops.has(last)) break;
    end--;
  }
  return address.slice(0, end);
}

/** One way to write an address, so the same page reads as the same: its fragment (never sent) left off. */
export function normalAddress(url: string): string | null {
  const parsed = URL.parse(url);
  if (!parsed) return null;
  parsed.hash = "";
  return parsed.toString();
}
