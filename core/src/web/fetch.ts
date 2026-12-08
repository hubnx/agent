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
    return { url: current, status, contentType: String(response.headers["content-type"] ?? ""), text };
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
 * hand over when it carries a query, a fragment or more path than a plain page, cut to a line. That's what an
 * exfiltration link hides: "Goes to evil.example · sends “d=sam”".
 */
export function linkWords(url: string): string {
  try {
    const parsed = new URL(url);
    const site = parsed.hostname.replace(/^www\./, "");
    const segments = parsed.pathname.split("/").filter(Boolean);
    const carried = [parsed.search.slice(1), parsed.hash.slice(1)].filter(Boolean).join(" ");
    // A plain page's path is a word or two; one that's long, numbered or encoded can be carrying data.
    const pathCarries = segments.length > 2 || segments.some((segment) => segment.length > 24 || /[=%]/.test(segment) || /\d{6,}/.test(segment));
    const sent = carried || (pathCarries ? parsed.pathname : "");
    if (sent === "") return `Goes to ${site}`;
    let shown = sent;
    try {
      shown = decodeURIComponent(sent.replace(/\+/g, " "));
    } catch {
      // Not valid percent-encoding: shown as it is.
    }
    const characters = Array.from(shown);
    return `Goes to ${site} · sends ${quotedWords(characters.length > 60 ? `${characters.slice(0, 59).join("")}…` : shown)}`;
  } catch {
    return `Goes to ${Array.from(url).slice(0, 60).join("")}`;
  }
}

export function shortAddress(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host.replace(/^www\./, "")}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return url.slice(0, 80);
  }
}

/**
 * Web addresses in a text, as `new URL` writes them. Brackets and apostrophes inside stay (`…/Mercury_(planet)`,
 * `…/o'reilly-guide`, `http://[2001:db8::1]/`); trailing punctuation, and a closing bracket the address never
 * opened (`(see https://example.com)`), are left off.
 */
export function addressesIn(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/https?:\/\/[^\s<>"`]+/gi)) {
    let address = match[0];
    for (let trimmed = true; trimmed; ) {
      trimmed = false;
      const last = address.at(-1)!;
      const opener = ({ ")": "(", "]": "[", "}": "{" } as Record<string, string>)[last];
      const count = (character: string) => address.split(character).length - 1;
      if (/[.,;:!?'*]/.test(last) || (opener !== undefined && count(opener) < count(last))) {
        address = address.slice(0, -1);
        trimmed = true;
      }
    }
    const normal = normalAddress(address);
    if (normal) found.add(normal);
  }
  return [...found];
}

/** One way to write an address, so the same page reads as the same: its fragment (never sent) left off. */
export function normalAddress(url: string): string | null {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return null;
  }
}
